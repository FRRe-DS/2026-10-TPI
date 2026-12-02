import { computeCanonicalEventPayloadHash } from '../../application/event-idempotency.util';
import {
  isM6NativeEventCandidate,
  mapM6EventEnvelope,
} from './m6-event.mapper';

describe('m6-event.mapper (M6 G12 EventEnvelope -> EventoEntrada M8)', () => {
  const baseEnvelope = {
    eventId: '11111111-1111-4111-8111-111111111111',
    eventVersion: 1,
    occurredAt: '2026-11-30T15:00:00.000Z',
    tripId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  };

  it('identifica sobres nativos de M6 sin confundirlos con eventos legados ni EventoEntrada', () => {
    expect(isM6NativeEventCandidate({ eventType: 'DriverArrived' })).toBe(true);
    expect(isM6NativeEventCandidate({ eventType: 'TripStarted' })).toBe(true);
    expect(isM6NativeEventCandidate({ eventType: 'TripCompleted' })).toBe(true);
    expect(isM6NativeEventCandidate({ eventType: 'TripCancelled' })).toBe(true);
    expect(isM6NativeEventCandidate({ eventType: 'TripCreated' })).toBe(true);
    expect(isM6NativeEventCandidate({ eventType: 'trip.completed' })).toBe(false);
    expect(isM6NativeEventCandidate({ eventType: 'reservation.created' })).toBe(false);
    expect(isM6NativeEventCandidate({ tipo: 'VIAJE_INICIADO' })).toBe(false);
  });

  it('mapea DriverArrived a VIAJE_ARRIBO_CONDUCTOR con CLIENTE y CONDUCTOR sin inventar contactos', () => {
    const result = mapM6EventEnvelope({
      ...baseEnvelope,
      eventType: 'DriverArrived',
      payload: {
        clientId: 'usr-cliente-1',
        driverId: 'usr-conductor-1',
      },
    });

    expect(result).toEqual({
      kind: 'mapped',
      evento: {
        eventoId: baseEnvelope.eventId,
        tipo: 'VIAJE_ARRIBO_CONDUCTOR',
        origen: 'M6',
        ocurridoEn: baseEnvelope.occurredAt,
        viajeId: baseEnvelope.tripId,
        destinatarios: [
          { usuarioId: 'usr-cliente-1', rol: 'CLIENTE' },
          { usuarioId: 'usr-conductor-1', rol: 'CONDUCTOR' },
        ],
      },
    });
  });

  it('mapea TripStarted a VIAJE_INICIADO de forma determinista', () => {
    const envelope = {
      ...baseEnvelope,
      eventType: 'TripStarted',
      payload: {
        clientId: 'usr-cliente-2',
        driverId: 'usr-conductor-2',
      },
    };

    const first = mapM6EventEnvelope(envelope);
    const second = mapM6EventEnvelope(envelope);

    expect(first).toEqual(second);
    expect(first.kind).toBe('mapped');
    if (first.kind === 'mapped' && second.kind === 'mapped') {
      expect(first.evento.tipo).toBe('VIAJE_INICIADO');
      expect(computeCanonicalEventPayloadHash(first.evento)).toBe(
        computeCanonicalEventPayloadHash(second.evento),
      );
    }
  });

  it('mapea TripCompleted a VIAJE_FINALIZADO conservando tipoVehiculo y sin inventar importe', () => {
    const result = mapM6EventEnvelope({
      ...baseEnvelope,
      eventType: 'TripCompleted',
      payload: {
        clientId: 'usr-cliente-3',
        driverId: 'usr-conductor-3',
        vehicleId: 'veh-1',
        vehicleType: 'AUTO',
        closure: { distanceKm: 5.4, durationSeconds: 720 },
        startedAt: '2026-11-30T14:48:00.000Z',
        completedAt: '2026-11-30T15:00:00.000Z',
        durationMinutes: 12,
      },
    });

    expect(result).toEqual({
      kind: 'mapped',
      evento: {
        eventoId: baseEnvelope.eventId,
        tipo: 'VIAJE_FINALIZADO',
        origen: 'M6',
        ocurridoEn: baseEnvelope.occurredAt,
        viajeId: baseEnvelope.tripId,
        destinatarios: [
          { usuarioId: 'usr-cliente-3', rol: 'CLIENTE' },
          { usuarioId: 'usr-conductor-3', rol: 'CONDUCTOR' },
        ],
        detalle: {
          tipoVehiculo: 'AUTO',
        },
      },
    });
    if (result.kind === 'mapped') {
      expect(result.evento.detalle?.importe).toBeUndefined();
    }
  });

  it('mapea TripCancelled a VIAJE_CANCELADO preservando actor, motivo y detalle', () => {
    const result = mapM6EventEnvelope({
      ...baseEnvelope,
      eventType: 'TripCancelled',
      payload: {
        requestId: 'req-1',
        clientId: 'usr-cliente-4',
        driverId: 'usr-conductor-4',
        cancelledBy: 'DRIVER',
        reason: 'VEHICLE_PROBLEM',
        detail: 'Pinchadura en ruta',
        previousState: 'PENDING_ARRIVAL',
        requiresRedispatch: true,
        secondsSinceCreation: 95,
      },
    });

    expect(result).toEqual({
      kind: 'mapped',
      evento: {
        eventoId: baseEnvelope.eventId,
        tipo: 'VIAJE_CANCELADO',
        origen: 'M6',
        ocurridoEn: baseEnvelope.occurredAt,
        viajeId: baseEnvelope.tripId,
        destinatarios: [
          { usuarioId: 'usr-cliente-4', rol: 'CLIENTE' },
          { usuarioId: 'usr-conductor-4', rol: 'CONDUCTOR' },
        ],
        detalle: {
          motivo: 'Cancelado por DRIVER - VEHICLE_PROBLEM: Pinchadura en ruta',
        },
      },
    });
  });

  it('reconoce TripCreated válido como evento omitido explícitamente sin mapearlo a VIAJE_ASIGNADO', () => {
    const result = mapM6EventEnvelope({
      ...baseEnvelope,
      eventType: 'TripCreated',
      payload: {
        requestId: 'req-1',
        clientId: 'usr-cliente-5',
        driverId: 'usr-conductor-5',
        vehicleId: 'veh-5',
        vehicleType: 'MOTO',
        reservationId: null,
        originLatitude: -27.45,
        originLongitude: -58.98,
        destinationLatitude: -27.46,
        destinationLongitude: -58.99,
      },
    });

    expect(result.kind).toBe('ignored');
    if (result.kind === 'ignored') {
      expect(result.eventType).toBe('TripCreated');
      expect(result.eventId).toBe(baseEnvelope.eventId);
      expect(result.reason).toContain('M5');
    }
  });

  it('marca como invalid sobres nativos de M6 incompletos o malformados', () => {
    expect(
      mapM6EventEnvelope({
        ...baseEnvelope,
        eventType: 'DriverArrived',
        payload: { clientId: 'solo-cliente' },
      }).kind,
    ).toBe('invalid');

    expect(
      mapM6EventEnvelope({
        ...baseEnvelope,
        eventType: 'TripCompleted',
        payload: { clientId: 'c1', driverId: 'd1', vehicleType: 'TRUCK', completedAt: '2026-11-30T15:00:00Z' },
      }).kind,
    ).toBe('invalid');

    expect(
      mapM6EventEnvelope({
        ...baseEnvelope,
        eventType: 'TripCancelled',
        payload: { clientId: 'c1', driverId: 'd1', cancelledBy: 'CLIENT' },
      }).kind,
    ).toBe('invalid');

    expect(
      mapM6EventEnvelope({
        ...baseEnvelope,
        eventVersion: '1',
        eventType: 'TripStarted',
        payload: { clientId: 'c1', driverId: 'd1' },
      }).kind,
    ).toBe('invalid');
  });
});
