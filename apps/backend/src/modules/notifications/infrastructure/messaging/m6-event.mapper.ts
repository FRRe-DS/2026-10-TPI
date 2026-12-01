import type { EventoEntrada } from '@g10-m8/contracts';

export type M6DomainEventType =
  | 'TripCreated'
  | 'DriverArrived'
  | 'TripStarted'
  | 'TripCompleted'
  | 'TripCancelled';

const M6_DOMAIN_EVENT_TYPES: ReadonlySet<string> = new Set<M6DomainEventType>([
  'TripCreated',
  'DriverArrived',
  'TripStarted',
  'TripCompleted',
  'TripCancelled',
]);

const VALID_VEHICLE_TYPES = new Set(['AUTO', 'MOTO']);
const VALID_CANCELLED_BY = new Set(['CLIENT', 'DRIVER', 'OPERATOR', 'SYSTEM']);

export type M6EventMappingResult =
  | { kind: 'mapped'; evento: EventoEntrada }
  | {
      kind: 'ignored';
      eventId: string;
      eventType: 'TripCreated';
      tripId: string;
      reason: string;
    }
  | { kind: 'invalid'; reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function isM6NativeEventCandidate(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.eventType === 'string' &&
    M6_DOMAIN_EVENT_TYPES.has(value.eventType)
  );
}

/**
 * Mapea de forma explícita y determinista un `EventEnvelope` nativo publicado por
 * M6 Grupo 12 (`m6.events`) al contrato canónico `EventoEntrada` de M8.
 *
 * - No inventa emails, teléfonos ni importes.
 * - `TripCreated` se valida y se omite explícitamente (la asignación `VIAJE_ASIGNADO`
 *   corresponde a M5 según el contrato oficial de M8).
 * - Los sobres malformados devuelven `{ kind: 'invalid', reason }` para enrutarse a DLQ.
 */
export function mapM6EventEnvelope(value: unknown): M6EventMappingResult {
  if (!isRecord(value)) {
    return { kind: 'invalid', reason: 'el sobre nativo de M6 no es un objeto JSON válido' };
  }

  const eventType = value.eventType;
  if (typeof eventType !== 'string' || !M6_DOMAIN_EVENT_TYPES.has(eventType)) {
    return { kind: 'invalid', reason: 'eventType nativo de M6 no soportado' };
  }

  const eventId = getNonEmptyString(value.eventId);
  const occurredAt = getNonEmptyString(value.occurredAt);
  const tripId = getNonEmptyString(value.tripId);
  const eventVersion = value.eventVersion;
  const payload = value.payload;

  if (
    !eventId ||
    !occurredAt ||
    !tripId ||
    typeof eventVersion !== 'number' ||
    !Number.isInteger(eventVersion) ||
    eventVersion < 1 ||
    !isRecord(payload)
  ) {
    return {
      kind: 'invalid',
      reason:
        'el sobre nativo de M6 no cumple los campos obligatorios (eventId, eventType, eventVersion, occurredAt, tripId, payload)',
    };
  }

  const clientId = getNonEmptyString(payload.clientId);
  const driverId = getNonEmptyString(payload.driverId);
  if (!clientId || !driverId) {
    return {
      kind: 'invalid',
      reason: `el payload nativo de M6 (${eventType}) debe incluir clientId y driverId`,
    };
  }

  const destinatarios: EventoEntrada['destinatarios'] = [
    { usuarioId: clientId, rol: 'CLIENTE' },
    { usuarioId: driverId, rol: 'CONDUCTOR' },
  ];

  switch (eventType as M6DomainEventType) {
    case 'TripCreated': {
      const requestId = getNonEmptyString(payload.requestId);
      const vehicleId = getNonEmptyString(payload.vehicleId);
      const vehicleType = getNonEmptyString(payload.vehicleType)?.toUpperCase();
      if (
        !requestId ||
        !vehicleId ||
        !vehicleType ||
        !VALID_VEHICLE_TYPES.has(vehicleType)
      ) {
        return {
          kind: 'invalid',
          reason:
            'el payload de TripCreated de M6 no cumple el esquema esperado (requestId, vehicleId, vehicleType)',
        };
      }
      return {
        kind: 'ignored',
        eventId,
        eventType: 'TripCreated',
        tripId,
        reason:
          'TripCreated es un evento de creación interna de viaje en M6; la notificación VIAJE_ASIGNADO corresponde a M5 según el contrato oficial de M8.',
      };
    }

    case 'DriverArrived':
      return {
        kind: 'mapped',
        evento: {
          eventoId: eventId,
          tipo: 'VIAJE_ARRIBO_CONDUCTOR',
          origen: 'M6',
          ocurridoEn: occurredAt,
          viajeId: tripId,
          destinatarios,
        },
      };

    case 'TripStarted':
      return {
        kind: 'mapped',
        evento: {
          eventoId: eventId,
          tipo: 'VIAJE_INICIADO',
          origen: 'M6',
          ocurridoEn: occurredAt,
          viajeId: tripId,
          destinatarios,
        },
      };

    case 'TripCompleted': {
      const vehicleType = getNonEmptyString(payload.vehicleType)?.toUpperCase();
      const completedAt = getNonEmptyString(payload.completedAt);
      if (
        !completedAt ||
        !vehicleType ||
        !VALID_VEHICLE_TYPES.has(vehicleType) ||
        (payload.closure !== undefined && !isRecord(payload.closure))
      ) {
        return {
          kind: 'invalid',
          reason:
            'el payload de TripCompleted de M6 no cumple el esquema esperado (vehicleType, completedAt)',
        };
      }

      const originAddress = getNonEmptyString(payload.originAddress);
      const destinationAddress = getNonEmptyString(payload.destinationAddress);

      return {
        kind: 'mapped',
        evento: {
          eventoId: eventId,
          tipo: 'VIAJE_FINALIZADO',
          origen: 'M6',
          ocurridoEn: occurredAt,
          viajeId: tripId,
          destinatarios,
          detalle: {
            ...(originAddress ? { origen: originAddress } : {}),
            ...(destinationAddress ? { destino: destinationAddress } : {}),
            tipoVehiculo: vehicleType as 'AUTO' | 'MOTO',
          },
        },
      };
    }

    case 'TripCancelled': {
      const reason = getNonEmptyString(payload.reason);
      const cancelledBy = getNonEmptyString(payload.cancelledBy)?.toUpperCase();
      if (
        !reason ||
        !cancelledBy ||
        !VALID_CANCELLED_BY.has(cancelledBy) ||
        (payload.detail !== undefined &&
          payload.detail !== null &&
          typeof payload.detail !== 'string')
      ) {
        return {
          kind: 'invalid',
          reason:
            'el payload de TripCancelled de M6 no cumple el esquema esperado (reason, cancelledBy)',
        };
      }

      const detail = getNonEmptyString(payload.detail);
      const rawMotivo = detail
        ? `Cancelado por ${cancelledBy} - ${reason}: ${detail}`
        : `Cancelado por ${cancelledBy} - ${reason}`;

      return {
        kind: 'mapped',
        evento: {
          eventoId: eventId,
          tipo: 'VIAJE_CANCELADO',
          origen: 'M6',
          ocurridoEn: occurredAt,
          viajeId: tripId,
          destinatarios,
          detalle: {
            motivo: rawMotivo.slice(0, 500),
          },
        },
      };
    }
  }
}
