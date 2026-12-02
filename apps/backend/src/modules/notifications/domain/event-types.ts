/**
 * Tipos de evento que M8 sabe procesar (esquema `TipoEvento` del contrato M8).
 * Cada notificación guarda el tipo del evento que la originó, para poder filtrar
 * `GET /api/v1/notificaciones?tipoEvento=...` y devolver `tipoEvento` en la respuesta.
 */
export const TIPOS_EVENTO = [
  'VIAJE_SOLICITADO',
  'VIAJE_ASIGNADO',
  'VIAJE_ARRIBO_CONDUCTOR',
  'VIAJE_INICIADO',
  'VIAJE_CANCELADO',
  'VIAJE_FINALIZADO',
  'RESERVA_CREADA',
  'RESERVA_MODIFICADA',
  'RESERVA_CONFIRMADA',
  'RESERVA_RECORDATORIO',
  'RESERVA_ACTIVADA',
  'RESERVA_CANCELADA',
  'RESERVA_VENCIDA',
  'PAGO_CAPTURADO',
  'REINTEGRO_REGISTRADO',
] as const;

export type TipoEvento = (typeof TIPOS_EVENTO)[number];

export function isTipoEvento(value: unknown): value is TipoEvento {
  return typeof value === 'string' && (TIPOS_EVENTO as readonly string[]).includes(value);
}

/**
 * Tipo de evento del contrato que corresponde a cada clave de ruteo de los eventos
 * canónicos que llegan por `urban_mobility_events`.
 */
const TIPO_EVENTO_POR_CLAVE: Record<string, TipoEvento> = {
  'trip.assigned': 'VIAJE_ASIGNADO',
  'driver.arrived': 'VIAJE_ARRIBO_CONDUCTOR',
  'trip.started': 'VIAJE_INICIADO',
  'trip.cancelled': 'VIAJE_CANCELADO',
  'trip.completed': 'VIAJE_FINALIZADO',
  'reservation.created': 'RESERVA_CREADA',
  'reservation.modified': 'RESERVA_MODIFICADA',
  'reservation.confirmed': 'RESERVA_CONFIRMADA',
  'reservation.reminder': 'RESERVA_RECORDATORIO',
  'reservation.activated': 'RESERVA_ACTIVADA',
  'reservation.cancelled': 'RESERVA_CANCELADA',
  'reservation.expired': 'RESERVA_VENCIDA',
};

export function tipoEventoDesdeClave(routingKey: unknown): TipoEvento | undefined {
  return typeof routingKey === 'string' ? TIPO_EVENTO_POR_CLAVE[routingKey] : undefined;
}

/** Normaliza un tipo informado por un evento: lo devuelve solo si es del contrato. */
export function normalizarTipoEvento(value: unknown): TipoEvento | undefined {
  const upper = typeof value === 'string' ? value.trim().toUpperCase() : undefined;
  return isTipoEvento(upper) ? upper : undefined;
}
