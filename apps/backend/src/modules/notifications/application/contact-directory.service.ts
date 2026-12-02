import { Injectable, Logger, Optional } from '@nestjs/common';
import { isEmail } from 'class-validator';
import {
  ContactDirectoryPort,
  ContactSource,
} from '../domain/ports/contact-directory.port';
import { NotificationRecipientInput } from './notification-channel.resolver';

/** Roles de persona que reciben avisos según el contrato (RolDestinatario). */
const RECIPIENT_ROLES = new Set(['CLIENTE', 'CONDUCTOR']);

/** Dominio de las direcciones sintéticas que M8 nunca debe guardar ni usar. */
const SYNTHETIC_EMAIL_DOMAIN = '@notificaciones.m8.local';

/** Evita escribir en la base en cada request del mismo usuario con el mismo email. */
const TOKEN_CAPTURE_TTL_MS = 10 * 60 * 1000;

export interface ContactIdentity {
  sub?: string;
  roles?: string[];
  email?: string;
}

function normalizeEmail(value?: string | null): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || !isEmail(trimmed)) return undefined;
  if (trimmed.toLowerCase().endsWith(SYNTHETIC_EMAIL_DOMAIN)) return undefined;
  return trimmed;
}

function normalizePhone(value?: string | null): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return /^\+[1-9][0-9]{6,14}$/.test(trimmed) ? trimmed : undefined;
}

/**
 * Agenda de contactos propia de M8 (RF-8.1, RF-8.2, RF-8.5, RNF-19).
 *
 * Reglas de negocio (contrato de M8):
 * - "El contacto lo informa quien emite el evento": cuando un destinatario trae email,
 *   se usa ese y además se recuerda para ese usuario.
 * - "M8 no consulta a otros módulos": la agenda solo se completa con lo que ya le llegó
 *   a M8 (cuerpo de eventos o claim `email` del token del propio usuario). Nunca consulta
 *   M1, M2 ni M3.
 * - Si un evento posterior trae solo `usuarioId` y `rol` (por ejemplo M6 o M7), M8 usa el
 *   último contacto conocido. Si no conoce ninguno, la notificación queda en FALLIDA,
 *   como indica el contrato.
 * - La agenda nunca rompe el procesamiento de un evento: ante un error de base se sigue
 *   con los datos originales.
 * - Privacidad (RNF-19): los emails no se registran en logs.
 */
@Injectable()
export class ContactDirectoryService {
  private readonly logger = new Logger(ContactDirectoryService.name);
  private readonly recentTokenCaptures = new Map<string, { email: string; at: number }>();

  constructor(@Optional() private readonly repository?: ContactDirectoryPort) {}

  /**
   * Completa el email de los destinatarios que no lo traen con el último contacto conocido
   * y recuerda los que sí lo traen. Devuelve una copia; nunca modifica la entrada.
   * Debe llamarse DESPUÉS de calcular el hash de idempotencia del evento.
   */
  async completeRecipients<T extends NotificationRecipientInput>(
    recipients: T[],
  ): Promise<T[]> {
    if (!this.repository || !Array.isArray(recipients)) {
      return recipients;
    }

    const completed: T[] = [];
    for (const recipient of recipients) {
      completed.push(await this.completeRecipient(recipient));
    }
    return completed;
  }

  /** Último email conocido del usuario, o undefined. */
  async findEmail(userId?: string | null): Promise<string | undefined> {
    const id = userId?.trim();
    if (!this.repository || !id) return undefined;
    try {
      const contact = await this.repository.findByUserId(id);
      return normalizeEmail(contact?.email);
    } catch (error) {
      this.logFailure('consultar', error);
      return undefined;
    }
  }

  /**
   * Recuerda el email del claim `email` de un token de CLIENTE o CONDUCTOR que llamó a M8.
   * Ignora tokens de servicio u operador: no son destinatarios de avisos.
   */
  async rememberFromIdentity(identity?: ContactIdentity | null): Promise<void> {
    if (!this.repository || !identity?.sub) return;
    const email = normalizeEmail(identity.email);
    if (!email) return;

    const roles = (identity.roles ?? []).map((r) => String(r).toUpperCase());
    if (roles.includes('SERVICIO') || roles.includes('OPERADOR')) return;
    const role = roles.find((r) => RECIPIENT_ROLES.has(r));
    if (!role) return;

    const userId = identity.sub.trim();
    const previous = this.recentTokenCaptures.get(userId);
    const now = Date.now();
    if (previous && previous.email === email && now - previous.at < TOKEN_CAPTURE_TTL_MS) {
      return;
    }

    // Solo se recuerda la captura si se guardó: ante un error, el próximo request reintenta.
    if (await this.save({ userId, role, email, source: 'TOKEN' })) {
      this.recentTokenCaptures.set(userId, { email, at: now });
    }
  }

  private async completeRecipient<T extends NotificationRecipientInput>(
    recipient: T,
  ): Promise<T> {
    const userId = recipient?.usuarioId?.trim();
    if (!userId) return recipient;

    const informedEmail = normalizeEmail(recipient.email);
    const informedPhone = normalizePhone(recipient.telefono);
    if (informedEmail) {
      // La agenda puede cambiar por el evento: el próximo token del usuario se vuelve a guardar.
      this.recentTokenCaptures.delete(userId);
    }
    if (informedEmail || informedPhone) {
      await this.save({
        userId,
        role: recipient.rol ? String(recipient.rol).toUpperCase() : null,
        email: informedEmail ?? null,
        phone: informedPhone ?? null,
        source: 'EVENTO',
      });
    }
    if (informedEmail) {
      return recipient;
    }

    const knownEmail = await this.findEmail(userId);
    return knownEmail ? { ...recipient, email: knownEmail } : recipient;
  }

  private async save(contact: {
    userId: string;
    role?: string | null;
    email?: string | null;
    phone?: string | null;
    source: ContactSource;
  }): Promise<boolean> {
    try {
      await this.repository!.upsert(contact);
      return true;
    } catch (error) {
      this.logFailure('guardar', error);
      return false;
    }
  }

  private logFailure(action: string, error: unknown): void {
    const reason = error instanceof Error ? error.message : String(error);
    this.logger.warn(`No se pudo ${action} un contacto en la agenda de M8: ${reason}`);
  }
}
