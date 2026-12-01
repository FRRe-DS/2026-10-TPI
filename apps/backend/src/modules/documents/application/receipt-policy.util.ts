import { isEmail } from 'class-validator';
import { ReceiptData, ReceiptMotivo } from '../domain/ports/receipt.repository.port';

export const ISO_4217_CURRENCY_REGEX = /^[A-Z]{3}$/;

export function isValidReceiptAmount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function isValidIsoCurrency(value: unknown): value is string {
  return (
    typeof value === 'string' && ISO_4217_CURRENCY_REGEX.test(value.trim())
  );
}

export function isSyntheticEmail(value?: string | null): boolean {
  return (
    typeof value === 'string' &&
    value.trim().toLowerCase().endsWith('@notificaciones.m8.local')
  );
}

export function sanitizeRealEmail(value?: string | null): string {
  if (typeof value !== 'string') {
    return '';
  }
  const trimmed = value.trim();
  if (!trimmed || isSyntheticEmail(trimmed) || !isEmail(trimmed)) {
    return '';
  }
  return trimmed;
}

export function resolveReceiptMotivo(tipoEvento: string): ReceiptMotivo | null {
  const upper = tipoEvento.trim().toUpperCase();
  if (upper === 'VIAJE_FINALIZADO') return 'FINALIZACION_VIAJE';
  if (upper === 'PAGO_CAPTURADO') return 'PAGO';
  if (upper === 'REINTEGRO_REGISTRADO') return 'REINTEGRO';
  return null;
}

export interface EventReceiptCandidate {
  tipo: string;
  viajeId?: string | null;
  pagoId?: string | null;
  destinatarios: Array<{
    usuarioId: string;
    rol?: string | null;
    email?: string | null;
  }>;
  detalle?: {
    importe?: {
      monto?: unknown;
      moneda?: unknown;
    } | null;
  } | null;
}

export interface EventReceiptEligibility {
  eligible: boolean;
  data?: ReceiptData;
  clienteDestIndex?: number;
  reason?: string;
  invalidImporte?: boolean;
}

/**
 * Evalúa si un evento de viaje o pago cuenta con información financiera real y
 * completa para emitir un comprobante, respetando estrictamente el contrato M8:
 * - Nunca fabrica montos de respaldo (como 3500), monedas ni emails sintéticos.
 * - Admite monto 0 (`Importe.monto >= 0`) pero rechaza negativos, NaN o infinitos.
 * - `PAGO_CAPTURADO` y `REINTEGRO_REGISTRADO` exigen `viajeId`, `pagoId`, monto y moneda válidos.
 * - `VIAJE_FINALIZADO` solo emite comprobante si informa monto y moneda explícitos y válidos.
 * - Nunca emite comprobante de cliente a nombre de un CONDUCTOR ni inventa `passengerId`.
 */
export function evaluateEventReceiptEligibility(
  event: EventReceiptCandidate,
  driverName?: string,
): EventReceiptEligibility {
  const motivo = resolveReceiptMotivo(event.tipo);
  if (!motivo) {
    return { eligible: false, reason: 'El tipo de evento no emite comprobante.' };
  }

  const viajeId =
    typeof event.viajeId === 'string' && event.viajeId.trim()
      ? event.viajeId.trim()
      : undefined;
  const pagoId =
    typeof event.pagoId === 'string' && event.pagoId.trim()
      ? event.pagoId.trim()
      : undefined;

  if (!viajeId) {
    return {
      eligible: false,
      reason: `El evento ${event.tipo} no incluye viajeId obligatorio para emitir comprobante.`,
    };
  }

  if ((motivo === 'PAGO' || motivo === 'REINTEGRO') && !pagoId) {
    return {
      eligible: false,
      reason: `El evento ${event.tipo} no incluye pagoId obligatorio para emitir comprobante.`,
    };
  }

  // Buscar destinatario CLIENTE real (nunca emitir comprobante a nombre de un CONDUCTOR)
  let clienteDestIndex = event.destinatarios.findIndex(
    (d) => d.rol?.trim().toUpperCase() === 'CLIENTE',
  );
  if (clienteDestIndex < 0) {
    clienteDestIndex = event.destinatarios.findIndex((d) => !d.rol);
  }
  if (clienteDestIndex < 0) {
    return {
      eligible: false,
      reason: 'El evento no incluye un destinatario CLIENTE para emitir comprobante.',
    };
  }

  const clienteDest = event.destinatarios[clienteDestIndex];
  const passengerId =
    typeof clienteDest.usuarioId === 'string'
      ? clienteDest.usuarioId.trim()
      : '';
  if (!passengerId) {
    return {
      eligible: false,
      reason: 'El destinatario CLIENTE no informa un usuarioId válido.',
    };
  }

  const importe = event.detalle?.importe;
  if (!importe || importe.monto === undefined || importe.monto === null) {
    return {
      eligible: false,
      reason: `El evento ${event.tipo} no informó importe real; no se emite comprobante financiero ficticio.`,
    };
  }

  if (!isValidReceiptAmount(importe.monto)) {
    return {
      eligible: false,
      invalidImporte: true,
      reason: `El importe informado (${String(importe.monto)}) no es un número finito mayor o igual a 0.`,
    };
  }

  if (!isValidIsoCurrency(importe.moneda)) {
    return {
      eligible: false,
      invalidImporte: true,
      reason: `La moneda informada (${String(importe.moneda)}) no cumple formato ISO 4217 de 3 letras mayúsculas.`,
    };
  }

  const passengerEmail = sanitizeRealEmail(clienteDest.email);

  return {
    eligible: true,
    clienteDestIndex,
    data: {
      tripId: viajeId,
      ...(pagoId ? { paymentId: pagoId } : {}),
      passengerId,
      passengerEmail,
      amount: importe.monto,
      currency: importe.moneda.trim(),
      ...(driverName ? { driverName } : {}),
      ...(motivo !== 'FINALIZACION_VIAJE' ? { motivo } : {}),
    },
  };
}
