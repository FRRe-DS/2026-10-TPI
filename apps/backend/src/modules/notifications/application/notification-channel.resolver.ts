import { isEmail } from 'class-validator';
import { NotificationChannelDto } from './dto/send-notification.dto';

export interface NotificationRecipientInput {
  usuarioId: string;
  rol?: string;
  email?: string | null;
  telefono?: string | null;
  canalesPreferidos?: string[] | null;
}

export interface ResolvedNotificationTarget {
  channel: NotificationChannelDto;
  recipient: string;
  deliverable: boolean;
  failureReason?: string;
}

const SUPPORTED_CHANNELS = new Set<NotificationChannelDto>([
  NotificationChannelDto.EMAIL,
  NotificationChannelDto.SMS,
  NotificationChannelDto.PUSH,
]);

/**
 * Canales con proveedor real implementado en M8.
 * Actualmente solo EMAIL cuenta con adaptador operativo (NodemailerEmailAdapter).
 */
export const IMPLEMENTED_NOTIFICATION_CHANNELS: ReadonlySet<NotificationChannelDto> =
  new Set<NotificationChannelDto>([NotificationChannelDto.EMAIL]);

function normalizeChannel(value: unknown): NotificationChannelDto | null {
  if (typeof value !== 'string') {
    return null;
  }
  const upper = value.trim().toUpperCase() as NotificationChannelDto;
  return SUPPORTED_CHANNELS.has(upper) ? upper : null;
}

export function getValidEmail(email?: string | null): string | undefined {
  if (typeof email !== 'string') {
    return undefined;
  }
  const trimmed = email.trim();
  return trimmed.length > 0 && isEmail(trimmed) ? trimmed : undefined;
}

function getValidPhone(telefono?: string | null): string | undefined {
  if (typeof telefono !== 'string') {
    return undefined;
  }
  const trimmed = telefono.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Resuelve el canal y destinatario real según el contrato oficial de M8:
 * - Nunca fabrica direcciones de correo sintéticas.
 * - Evalúa `canalesPreferidos` en orden de preferencia; si falta, usa EMAIL por defecto.
 * - Solo marca un canal como entregable si existe proveedor implementado y contacto válido.
 * - Si no existe ningún canal utilizable, devuelve `deliverable: false` con un motivo claro
 *   para persistir la notificación como FALLIDA sin reintentos inútiles.
 */
export function resolveNotificationDeliveryTarget(
  dest: NotificationRecipientInput,
): ResolvedNotificationTarget {
  const userId = dest.usuarioId.trim();
  const validEmail = getValidEmail(dest.email);
  const validPhone = getValidPhone(dest.telefono);

  const preferredChannels = Array.isArray(dest.canalesPreferidos)
    ? dest.canalesPreferidos
        .map((ch) => normalizeChannel(ch))
        .filter((ch): ch is NotificationChannelDto => ch !== null)
    : [];

  if (preferredChannels.length > 0) {
    for (const channel of preferredChannels) {
      if (
        channel === NotificationChannelDto.EMAIL &&
        IMPLEMENTED_NOTIFICATION_CHANNELS.has(NotificationChannelDto.EMAIL) &&
        validEmail
      ) {
        return {
          channel: NotificationChannelDto.EMAIL,
          recipient: validEmail,
          deliverable: true,
        };
      }
    }

    const primaryChannel = preferredChannels[0];
    if (primaryChannel === NotificationChannelDto.PUSH) {
      const alsoPreferredEmail = preferredChannels.includes(
        NotificationChannelDto.EMAIL,
      );
      return {
        channel: NotificationChannelDto.PUSH,
        recipient: userId,
        deliverable: false,
        failureReason: alsoPreferredEmail
          ? 'No existe un medio de entrega disponible: no hay un proveedor configurado para el canal PUSH y no se informó una dirección de email válida.'
          : 'No hay un proveedor configurado para el canal PUSH.',
      };
    }

    if (primaryChannel === NotificationChannelDto.SMS) {
      const alsoPreferredEmail = preferredChannels.includes(
        NotificationChannelDto.EMAIL,
      );
      return {
        channel: NotificationChannelDto.SMS,
        recipient: validPhone ?? userId,
        deliverable: false,
        failureReason: alsoPreferredEmail
          ? 'No existe un medio de entrega disponible: no hay un proveedor configurado para el canal SMS y no se informó una dirección de email válida.'
          : 'No hay un proveedor configurado para el canal SMS.',
      };
    }

    return {
      channel: NotificationChannelDto.EMAIL,
      recipient: userId,
      deliverable: false,
      failureReason:
        'No existe un medio de entrega disponible: el destinatario no informó una dirección de email válida.',
    };
  }

  if (validEmail) {
    return {
      channel: NotificationChannelDto.EMAIL,
      recipient: validEmail,
      deliverable: true,
    };
  }

  return {
    channel: NotificationChannelDto.EMAIL,
    recipient: userId,
    deliverable: false,
    failureReason: validPhone
      ? 'No existe un medio de entrega disponible: no se informó una dirección de email válida y no hay un proveedor configurado para el canal SMS.'
      : 'No existe un medio de entrega disponible: el destinatario no informó email ni teléfono.',
  };
}
