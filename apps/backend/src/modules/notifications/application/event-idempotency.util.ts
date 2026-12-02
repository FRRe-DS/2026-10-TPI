import * as crypto from 'crypto';

export interface CanonicalEventRecipientInput {
  usuarioId: string;
  rol?: string | null;
  email?: string | null;
  telefono?: string | null;
  canalesPreferidos?: string[] | null;
}

export interface CanonicalEventDetalleInput {
  origen?: string | null;
  destino?: string | null;
  fechaProgramada?: string | null;
  zonaHoraria?: string | null;
  tipoVehiculo?: string | null;
  motivo?: string | null;
  importe?: {
    monto?: number | null;
    moneda?: string | null;
  } | null;
}

export interface CanonicalEventPayloadInput {
  tipo: string;
  origen: string;
  viajeId?: string | null;
  reservaId?: string | null;
  pagoId?: string | null;
  destinatarios: CanonicalEventRecipientInput[];
  detalle?: CanonicalEventDetalleInput | null;
}

function normalizeOptionalString(value?: string | null): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeDetalle(detalle?: CanonicalEventDetalleInput | null) {
  if (!detalle) {
    return null;
  }
  const importe =
    detalle.importe &&
    typeof detalle.importe.monto === 'number' &&
    Number.isFinite(detalle.importe.monto)
      ? {
          monto: detalle.importe.monto,
          moneda: (normalizeOptionalString(detalle.importe.moneda) ?? 'ARS').toUpperCase(),
        }
      : null;

  const normalized = {
    origen: normalizeOptionalString(detalle.origen),
    destino: normalizeOptionalString(detalle.destino),
    fechaProgramada: normalizeOptionalString(detalle.fechaProgramada),
    zonaHoraria: normalizeOptionalString(detalle.zonaHoraria),
    tipoVehiculo: normalizeOptionalString(detalle.tipoVehiculo)?.toUpperCase() ?? null,
    motivo: normalizeOptionalString(detalle.motivo),
    importe,
  };

  return Object.values(normalized).some((value) => value !== null) ? normalized : null;
}

/**
 * Calcula un hash SHA-256 canónico del contenido de un EventoEntrada:
 * - Independiente del orden en el que aparezcan los `destinatarios`.
 * - Compartido entre REST (`POST /api/v1/eventos`) y RabbitMQ (`TripCompletedConsumer`).
 * - Sensible a cualquier cambio real de contenido (tipo, origen, referencias, destinatarios,
 *   datos de contacto, preferencias de canales o detalle) para detectar conflictos de idempotencia.
 */
export function computeCanonicalEventPayloadHash(
  event: CanonicalEventPayloadInput,
): string {
  const normalizedRecipients = event.destinatarios
    .map((dest) => {
      const canales =
        Array.isArray(dest.canalesPreferidos) && dest.canalesPreferidos.length > 0
          ? dest.canalesPreferidos
              .map((ch) => String(ch).trim().toUpperCase())
              .filter(Boolean)
          : null;

      return {
        usuarioId: dest.usuarioId.trim(),
        rol: normalizeOptionalString(dest.rol)?.toUpperCase() ?? null,
        email: normalizeOptionalString(dest.email)?.toLowerCase() ?? null,
        telefono: normalizeOptionalString(dest.telefono),
        canalesPreferidos: canales && canales.length > 0 ? canales : null,
      };
    })
    .sort((a, b) => {
      const keyA = `${a.usuarioId}|${a.rol ?? ''}|${a.email ?? ''}|${a.telefono ?? ''}|${(a.canalesPreferidos ?? []).join(',')}`;
      const keyB = `${b.usuarioId}|${b.rol ?? ''}|${b.email ?? ''}|${b.telefono ?? ''}|${(b.canalesPreferidos ?? []).join(',')}`;
      return keyA.localeCompare(keyB);
    });

  const normalized = JSON.stringify({
    tipo: event.tipo.trim().toUpperCase(),
    origen: event.origen.trim().toUpperCase(),
    viajeId: normalizeOptionalString(event.viajeId),
    reservaId: normalizeOptionalString(event.reservaId),
    pagoId: normalizeOptionalString(event.pagoId),
    destinatarios: normalizedRecipients,
    detalle: normalizeDetalle(event.detalle),
  });

  return crypto.createHash('sha256').update(normalized).digest('hex');
}
