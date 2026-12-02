import { UnprocessableEntityException } from '@nestjs/common';
import { Channel, ChannelModel, ConsumeMessage } from 'amqplib';
import * as amqp from 'amqplib';
import { EventsController, EventoEntradaDto } from '../../simulator/events.controller';
import { IssueReceiptUseCase } from '../../documents/application/use-cases/issue-receipt.use-case';
import {
  CreateNotificationLog,
  NotificationLogFilters,
  NotificationLogRecord,
  NotificationLogRepositoryPort,
  ProcessedEventRecord,
  UpdateNotificationLog,
} from '../domain/ports/notification-log.repository.port';
import { NotificationSenderPort } from '../domain/ports/notification-sender.port';
import { TripCompletedConsumer } from '../infrastructure/messaging/trip-completed.consumer';
import { computeCanonicalEventPayloadHash } from './event-idempotency.util';
import { NotificationsService } from './notifications.service';
import { SendNotificationUseCase } from './use-cases/send-notification.use-case';

/**
 * Doble de repositorio que replica las restricciones reales de PostgreSQL:
 * - @@unique([eventId, recipientUserId]) en NotificationLog (lanza P2002 en colisión)
 * - @id en ProcessedEvent.eventId (lanza P2002 en colisión)
 */
class FakePostgresNotificationRepository extends NotificationLogRepositoryPort {
  readonly logs: NotificationLogRecord[] = [];
  readonly processedEvents = new Map<string, ProcessedEventRecord>();
  private seq = 0;

  async create(log: CreateNotificationLog): Promise<Pick<NotificationLogRecord, 'id'>> {
    if (log.eventId && log.recipientUserId) {
      const duplicate = this.logs.find(
        (existing) =>
          existing.eventId === log.eventId &&
          existing.recipientUserId === log.recipientUserId,
      );
      if (duplicate) {
        const err: any = new Error('Unique constraint failed on (eventId, recipientUserId)');
        err.code = 'P2002';
        throw err;
      }
    }

    this.seq++;
    const now = new Date();
    const record: NotificationLogRecord = {
      id: `notif-${this.seq}`,
      eventId: log.eventId ?? null,
      recipientUserId: log.recipientUserId ?? null,
      channel: log.channel,
      recipient: log.recipient,
      subject: log.subject,
      content: log.content,
      status: log.status,
      retryCount: log.retryCount,
      lastError: log.lastError ?? null,
      referenceId: log.referenceId,
      referenceType: log.referenceType,
      createdAt: now,
      updatedAt: now,
    };
    this.logs.push(record);
    return { id: record.id };
  }

  async update(
    id: string,
    log: UpdateNotificationLog,
  ): Promise<Pick<NotificationLogRecord, 'id'>> {
    const existing = this.logs.find((item) => item.id === id);
    if (!existing) {
      throw new Error(`Log ${id} no encontrado`);
    }
    existing.status = log.status;
    existing.retryCount = log.retryCount;
    existing.lastError = log.lastError;
    existing.updatedAt = new Date();
    return { id: existing.id };
  }

  async findByEventId(eventId: string): Promise<NotificationLogRecord | null> {
    return this.logs.find((item) => item.eventId === eventId) ?? null;
  }

  async findByEventAndRecipient(
    eventId: string,
    recipientUserId: string,
  ): Promise<NotificationLogRecord | null> {
    return (
      this.logs.find(
        (item) =>
          item.eventId === eventId && item.recipientUserId === recipientUserId,
      ) ?? null
    );
  }

  async findAllByEventId(eventId: string): Promise<NotificationLogRecord[]> {
    return this.logs.filter((item) => item.eventId === eventId);
  }

  async findById(id: string): Promise<NotificationLogRecord | null> {
    return this.logs.find((item) => item.id === id) ?? null;
  }

  async findMany(filters: NotificationLogFilters = {}): Promise<NotificationLogRecord[]> {
    return this.logs.filter((item) => {
      if (
        filters.recipient &&
        item.recipientUserId !== filters.recipient &&
        !item.recipient.includes(filters.recipient)
      ) {
        return false;
      }
      if (filters.status && item.status !== filters.status) {
        return false;
      }
      return true;
    });
  }

  async findProcessedEvent(eventId: string): Promise<ProcessedEventRecord | null> {
    return this.processedEvents.get(eventId) ?? null;
  }

  async createProcessedEvent(
    event: Omit<ProcessedEventRecord, 'receivedAt'> & { receivedAt?: Date },
  ): Promise<ProcessedEventRecord> {
    if (this.processedEvents.has(event.eventId)) {
      const err: any = new Error('Unique constraint failed on ProcessedEvent.eventId');
      err.code = 'P2002';
      throw err;
    }
    const record: ProcessedEventRecord = {
      eventId: event.eventId,
      payloadHash: event.payloadHash,
      receivedAt: event.receivedAt ?? new Date(),
    };
    this.processedEvents.set(event.eventId, record);
    return record;
  }
}

describe('Múltiples destinatarios e idempotencia compartida REST + RabbitMQ', () => {
  let repo: FakePostgresNotificationRepository;
  let sender: jest.Mocked<NotificationSenderPort>;
  let useCase: SendNotificationUseCase;
  let notificationsService: NotificationsService;
  let eventsController: EventsController;
  let consumer: TripCompletedConsumer;
  let issueReceiptUseCase: { execute: jest.Mock };

  let connectSpy: jest.SpyInstance;
  let messageHandler: (message: ConsumeMessage | null) => void;
  let ack: jest.Mock;
  let nack: jest.Mock;
  let publish: jest.Mock;
  let sendToQueue: jest.Mock;

  const makeMessage = (
    payload: unknown,
    retryCount = 0,
    routingKey = 'trip.completed',
  ): ConsumeMessage =>
    ({
      content: Buffer.from(JSON.stringify(payload)),
      fields: { routingKey },
      properties: {
        headers: retryCount > 0 ? { 'x-notification-retry-count': retryCount } : {},
      },
    }) as unknown as ConsumeMessage;

  const deliverRabbit = async (message: ConsumeMessage) => {
    messageHandler(message);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  };

  beforeEach(async () => {
    repo = new FakePostgresNotificationRepository();
    sender = {
      send: jest.fn().mockResolvedValue(undefined),
    } as jest.Mocked<NotificationSenderPort>;
    useCase = new SendNotificationUseCase(sender, repo);
    notificationsService = new NotificationsService(useCase, repo);
    issueReceiptUseCase = {
      execute: jest.fn().mockResolvedValue({
        receipt: {
          id: 'rec-1',
          receiptCode: 'REC-2026-00001',
          tripId: 'trip-100',
          passengerId: 'usr-cliente-1',
          passengerEmail: 'cliente@ejemplo.com',
          amount: 4500,
          currency: 'ARS',
          issuedAt: new Date('2026-11-30T10:00:00Z'),
        },
        pdf: Buffer.from('%PDF-1.3\ntest\n%%EOF\n', 'latin1'),
      }),
    };
    eventsController = new EventsController(
      notificationsService,
      issueReceiptUseCase as unknown as IssueReceiptUseCase,
    );

    ack = jest.fn();
    nack = jest.fn();
    publish = jest.fn().mockReturnValue(true);
    sendToQueue = jest.fn().mockReturnValue(true);

    const channel = {
      assertExchange: jest.fn().mockResolvedValue(undefined),
      assertQueue: jest.fn().mockResolvedValue(undefined),
      bindQueue: jest.fn().mockResolvedValue(undefined),
      publish,
      sendToQueue,
      waitForConfirms: jest.fn().mockResolvedValue(undefined),
      prefetch: jest.fn().mockResolvedValue(undefined),
      consume: jest.fn().mockImplementation(
        async (_q: string, cb: (msg: ConsumeMessage | null) => void) => {
          messageHandler = cb;
          return { consumerTag: 'tag-1' };
        },
      ),
      ack,
      nack,
      close: jest.fn().mockResolvedValue(undefined),
    } as unknown as Channel;

    const connection = {
      createConfirmChannel: jest.fn().mockResolvedValue(channel),
      on: jest.fn(),
      close: jest.fn().mockResolvedValue(undefined),
    } as unknown as ChannelModel;

    connectSpy = jest.spyOn(amqp, 'connect').mockResolvedValue(connection);
    consumer = new TripCompletedConsumer(
      notificationsService,
      issueReceiptUseCase as unknown as IssueReceiptUseCase,
    );
    await consumer.onModuleInit();
  });

  afterEach(async () => {
    await consumer.onModuleDestroy();
    connectSpy.mockRestore();
  });

  it('1. Evento con CLIENTE y CONDUCTOR con email válido genera dos notificaciones independientes con el mismo eventoId UUID', async () => {
    const eventoId = '11111111-1111-4111-8111-111111111111';
    const event = {
      eventoId,
      tipo: 'VIAJE_INICIADO',
      origen: 'M6',
      ocurridoEn: '2026-11-30T10:00:00Z',
      viajeId: 'trip-multi-1',
      destinatarios: [
        { usuarioId: 'usr-cliente-1', rol: 'CLIENTE', email: 'cliente@ejemplo.com' },
        { usuarioId: 'usr-conductor-1', rol: 'CONDUCTOR', email: 'conductor@ejemplo.com' },
      ],
    };

    const msg = makeMessage(event);
    await deliverRabbit(msg);

    expect(sender.send).toHaveBeenCalledTimes(2);
    expect(repo.logs).toHaveLength(2);
    expect(repo.logs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          eventId: eventoId,
          recipientUserId: 'usr-cliente-1',
          recipient: 'cliente@ejemplo.com',
          status: 'SENT',
        }),
        expect.objectContaining({
          eventId: eventoId,
          recipientUserId: 'usr-conductor-1',
          recipient: 'conductor@ejemplo.com',
          status: 'SENT',
        }),
      ]),
    );
    expect(ack).toHaveBeenCalledWith(msg);
    expect(sendToQueue).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it('2. CLIENTE con email y CONDUCTOR sin contacto: persiste una ENVIADA y una FALLIDA con el mismo eventoId, sin reintentos ni DLQ', async () => {
    const eventoId = '22222222-2222-4222-8222-222222222222';
    const event = {
      eventoId,
      tipo: 'VIAJE_FINALIZADO',
      origen: 'M6',
      ocurridoEn: '2026-11-30T10:05:00Z',
      viajeId: 'trip-100',
      destinatarios: [
        { usuarioId: 'usr-cliente-1', rol: 'CLIENTE', email: 'cliente@ejemplo.com' },
        { usuarioId: 'usr-conductor-1', rol: 'CONDUCTOR' },
      ],
      detalle: { importe: { monto: 4500, moneda: 'ARS' } },
    };

    const msg = makeMessage(event);
    await deliverRabbit(msg);

    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(sender.send).toHaveBeenCalledWith(
      expect.objectContaining({
        recipient: 'cliente@ejemplo.com',
        attachments: [expect.objectContaining({ filename: 'comprobante-REC-2026-00001.pdf' })],
      }),
    );
    expect(repo.logs).toHaveLength(2);

    const clienteLog = repo.logs.find((l) => l.recipientUserId === 'usr-cliente-1')!;
    const conductorLog = repo.logs.find((l) => l.recipientUserId === 'usr-conductor-1')!;

    expect(clienteLog).toMatchObject({
      eventId: eventoId,
      recipientUserId: 'usr-cliente-1',
      recipient: 'cliente@ejemplo.com',
      status: 'SENT',
      lastError: null,
    });
    expect(conductorLog).toMatchObject({
      eventId: eventoId,
      recipientUserId: 'usr-conductor-1',
      recipient: 'usr-conductor-1',
      status: 'FAILED',
      retryCount: 0,
      lastError: expect.stringContaining('No existe un medio de entrega disponible'),
    });
    expect(conductorLog.recipient).not.toContain('@notificaciones.m8.local');

    expect(ack).toHaveBeenCalledWith(msg);
    expect(sendToQueue).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it('3. Dos destinatarios sin contacto generan dos registros FALLIDA sin correos sintéticos ni DLQ', async () => {
    const eventoId = '33333333-3333-4333-8333-333333333333';
    const event = {
      eventoId,
      tipo: 'VIAJE_INICIADO',
      origen: 'M6',
      ocurridoEn: '2026-11-30T10:10:00Z',
      viajeId: 'trip-nocontact',
      destinatarios: [
        { usuarioId: 'usr-cliente-nc', rol: 'CLIENTE' },
        { usuarioId: 'usr-conductor-nc', rol: 'CONDUCTOR' },
      ],
    };

    const msg = makeMessage(event);
    await deliverRabbit(msg);

    expect(sender.send).not.toHaveBeenCalled();
    expect(repo.logs).toHaveLength(2);
    for (const log of repo.logs) {
      expect(log.eventId).toBe(eventoId);
      expect(log.status).toBe('FAILED');
      expect(log.retryCount).toBe(0);
      expect(log.recipient).not.toContain('@notificaciones.m8.local');
      expect(log.lastError).toContain('No existe un medio de entrega disponible');
    }
    expect(repo.logs.map((l) => l.recipientUserId).sort()).toEqual([
      'usr-cliente-nc',
      'usr-conductor-nc',
    ]);
    expect(ack).toHaveBeenCalledWith(msg);
    expect(sendToQueue).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it('4. Reentrega del mismo evento por RabbitMQ no duplica notificaciones ni reenvía correos', async () => {
    const eventoId = '44444444-4444-4444-8444-444444444444';
    const event = {
      eventoId,
      tipo: 'VIAJE_INICIADO',
      origen: 'M6',
      ocurridoEn: '2026-11-30T10:15:00Z',
      viajeId: 'trip-redeliver',
      destinatarios: [
        { usuarioId: 'usr-c', rol: 'CLIENTE', email: 'c@ejemplo.com' },
        { usuarioId: 'usr-d', rol: 'CONDUCTOR' },
      ],
    };

    const msg1 = makeMessage(event);
    const msg2 = makeMessage(event);
    await deliverRabbit(msg1);
    await deliverRabbit(msg2);

    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(repo.logs).toHaveLength(2);
    expect(ack).toHaveBeenCalledWith(msg1);
    expect(ack).toHaveBeenCalledWith(msg2);
  });

  it('5. Deduplicación compartida entre REST y RabbitMQ (en ambos sentidos)', async () => {
    // 5a. Primero llega por REST, luego por RabbitMQ
    const eventoRestPrimero: EventoEntradaDto = {
      eventoId: '55555555-5555-4555-8555-555555555551',
      tipo: 'VIAJE_INICIADO',
      origen: 'M6',
      ocurridoEn: '2026-11-30T10:20:00Z',
      viajeId: 'trip-rest-rmq',
      destinatarios: [
        { usuarioId: 'usr-c1', rol: 'CLIENTE', email: 'c1@ejemplo.com' },
        { usuarioId: 'usr-d1', rol: 'CONDUCTOR', email: 'd1@ejemplo.com' },
      ],
    };

    await eventsController.recibirEvento(eventoRestPrimero);
    expect(sender.send).toHaveBeenCalledTimes(2);
    expect(repo.logs).toHaveLength(2);
    expect(repo.logs.every((l) => l.eventId === eventoRestPrimero.eventoId)).toBe(true);

    const rmqCopy = makeMessage(eventoRestPrimero);
    await deliverRabbit(rmqCopy);

    // No reenvía correos ni duplica filas
    expect(sender.send).toHaveBeenCalledTimes(2);
    expect(repo.logs).toHaveLength(2);
    expect(ack).toHaveBeenCalledWith(rmqCopy);

    // 5b. Primero llega por RabbitMQ, luego por REST
    const eventoRmqPrimero: EventoEntradaDto = {
      eventoId: '55555555-5555-4555-8555-555555555552',
      tipo: 'VIAJE_INICIADO',
      origen: 'M6',
      ocurridoEn: '2026-11-30T10:22:00Z',
      viajeId: 'trip-rmq-rest',
      destinatarios: [
        { usuarioId: 'usr-c2', rol: 'CLIENTE', email: 'c2@ejemplo.com' },
        { usuarioId: 'usr-d2', rol: 'CONDUCTOR' },
      ],
    };

    const rmqFirst = makeMessage(eventoRmqPrimero);
    await deliverRabbit(rmqFirst);
    expect(sender.send).toHaveBeenCalledTimes(3); // +1 (solo c2)
    expect(repo.logs).toHaveLength(4); // +2 (c2 SENT, d2 FAILED)

    const restRes = await eventsController.recibirEvento(eventoRmqPrimero);
    expect(restRes.eventoId).toBe(eventoRmqPrimero.eventoId);
    // REST detecta el evento ya registrado por RabbitMQ y no duplica entregas
    expect(sender.send).toHaveBeenCalledTimes(3);
    expect(repo.logs).toHaveLength(4);
  });

  it('6. Mismo evento con destinatarios en diferente orden mantiene la misma identidad y no genera conflicto ni duplicados', async () => {
    const eventoId = '66666666-6666-4666-8666-666666666666';
    const ordenA: EventoEntradaDto = {
      eventoId,
      tipo: 'VIAJE_ASIGNADO',
      origen: 'M5',
      ocurridoEn: '2026-11-30T10:25:00Z',
      viajeId: 'trip-order',
      destinatarios: [
        { usuarioId: 'usr-cliente', rol: 'CLIENTE', email: 'cliente@ejemplo.com' },
        { usuarioId: 'usr-conductor', rol: 'CONDUCTOR', email: 'conductor@ejemplo.com' },
      ],
    };
    const ordenB: EventoEntradaDto = {
      ...ordenA,
      destinatarios: [
        { usuarioId: 'usr-conductor', rol: 'CONDUCTOR', email: 'conductor@ejemplo.com' },
        { usuarioId: 'usr-cliente', rol: 'CLIENTE', email: 'cliente@ejemplo.com' },
      ],
    };

    expect(computeCanonicalEventPayloadHash(ordenA)).toBe(
      computeCanonicalEventPayloadHash(ordenB),
    );

    const firstRest = await eventsController.recibirEvento(ordenA);
    const secondRest = await eventsController.recibirEvento(ordenB);
    expect(secondRest).toEqual(firstRest);

    const rmqReversed = makeMessage(ordenB);
    await deliverRabbit(rmqReversed);

    expect(sender.send).toHaveBeenCalledTimes(2);
    expect(repo.logs).toHaveLength(2);
    expect(ack).toHaveBeenCalledWith(rmqReversed);
    expect(publish).not.toHaveBeenCalled();
  });

  it('7. Mismo eventoId con contenido distinto se rechaza como conflicto (422 en REST y DLQ en RabbitMQ sin tocar logs existentes)', async () => {
    const eventoId = '77777777-7777-4777-8777-777777777777';
    const original: EventoEntradaDto = {
      eventoId,
      tipo: 'VIAJE_INICIADO',
      origen: 'M6',
      ocurridoEn: '2026-11-30T10:30:00Z',
      viajeId: 'trip-original',
      destinatarios: [
        { usuarioId: 'usr-c', rol: 'CLIENTE', email: 'c@ejemplo.com' },
      ],
    };
    const altered: EventoEntradaDto = {
      ...original,
      viajeId: 'trip-distinto',
    };

    await eventsController.recibirEvento(original);
    expect(repo.logs).toHaveLength(1);

    // Conflicto en REST -> 422
    await expect(eventsController.recibirEvento(altered)).rejects.toThrow(
      UnprocessableEntityException,
    );

    // Conflicto en RabbitMQ (usando evento ya registrado por REST) -> DLQ sin reenviar ni alterar logs
    const rmqConflict = makeMessage(altered);
    await deliverRabbit(rmqConflict);

    expect(publish).toHaveBeenCalledWith(
      'notifications.dlx',
      'notifications.failed',
      rmqConflict.content,
      expect.objectContaining({
        headers: expect.objectContaining({
          'x-failure-reason': expect.stringContaining('conflicto de idempotencia'),
        }),
      }),
    );
    expect(ack).toHaveBeenCalledWith(rmqConflict);
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(repo.logs).toHaveLength(1);
  });

  it('8. Error transitorio de un destinatario reintenta solo al pendiente sin reenviar al exitoso ni alterar al fallido permanente', async () => {
    const eventoId = '88888888-8888-4888-8888-888888888888';
    const event = {
      eventoId,
      tipo: 'VIAJE_INICIADO',
      origen: 'M6',
      ocurridoEn: '2026-11-30T10:35:00Z',
      viajeId: 'trip-partial-retry',
      destinatarios: [
        { usuarioId: 'usr-cliente', rol: 'CLIENTE', email: 'cliente@ejemplo.com' },
        { usuarioId: 'usr-conductor', rol: 'CONDUCTOR', email: 'conductor@ejemplo.com' },
      ],
    };

    // Intento 0: CLIENTE tiene éxito, CONDUCTOR falla transitoriamente por SMTP
    sender.send.mockImplementation(async (msg) => {
      if (msg.recipient === 'conductor@ejemplo.com') {
        throw new Error('SMTP temporalmente caído');
      }
    });

    const attempt0 = makeMessage(event, 0);
    await deliverRabbit(attempt0);

    expect(sender.send).toHaveBeenCalledTimes(2);
    expect(sendToQueue).toHaveBeenCalledTimes(1);
    expect(ack).toHaveBeenCalledWith(attempt0);

    const clienteLogAfter0 = await repo.findByEventAndRecipient(eventoId, 'usr-cliente');
    const conductorLogAfter0 = await repo.findByEventAndRecipient(eventoId, 'usr-conductor');
    expect(clienteLogAfter0?.status).toBe('SENT');
    expect(conductorLogAfter0?.status).toBe('PENDING');

    // Intento 1 (reintento): SMTP se recupera -> SOLO se envía a CONDUCTOR, nunca se reenvía a CLIENTE
    sender.send.mockResolvedValue(undefined);
    const attempt1 = makeMessage(event, 1);
    await deliverRabbit(attempt1);

    expect(sender.send).toHaveBeenCalledTimes(3); // 2 del intento 0 + 1 del intento 1 (solo CONDUCTOR)
    expect(sender.send.mock.calls[2][0].recipient).toBe('conductor@ejemplo.com');
    expect(sendToQueue).toHaveBeenCalledTimes(1); // No vuelve a reencolar
    expect(publish).not.toHaveBeenCalled();
    expect(ack).toHaveBeenCalledWith(attempt1);

    const conductorLogAfter1 = await repo.findByEventAndRecipient(eventoId, 'usr-conductor');
    expect(conductorLogAfter1?.status).toBe('SENT');
    expect(conductorLogAfter1?.retryCount).toBe(1);
  });

  it('8b. Al agotar reintentos en DLQ, markFailed solo marca PENDING como FAILED y preserva SENT y FAILED permanentes', async () => {
    const eventoId = '88888888-8888-4888-8888-888888888889';
    const event = {
      eventoId,
      tipo: 'VIAJE_INICIADO',
      origen: 'M6',
      ocurridoEn: '2026-11-30T10:36:00Z',
      viajeId: 'trip-partial-dlq',
      destinatarios: [
        { usuarioId: 'usr-cliente', rol: 'CLIENTE', email: 'cliente@ejemplo.com' },
        { usuarioId: 'usr-conductor', rol: 'CONDUCTOR', email: 'conductor@ejemplo.com' },
        { usuarioId: 'usr-tercero', rol: 'CONDUCTOR' },
      ],
    };

    sender.send.mockImplementation(async (msg) => {
      if (msg.recipient === 'conductor@ejemplo.com') {
        throw new Error('SMTP down');
      }
    });

    for (const retryCount of [0, 1, 2, 3]) {
      await deliverRabbit(makeMessage(event, retryCount));
    }

    // CLIENTE solo se envió 1 vez (intento 0); CONDUCTOR se intentó 4 veces; TERCERO 0 veces SMTP
    const clienteCalls = sender.send.mock.calls.filter(
      ([m]) => m.recipient === 'cliente@ejemplo.com',
    );
    const conductorCalls = sender.send.mock.calls.filter(
      ([m]) => m.recipient === 'conductor@ejemplo.com',
    );
    expect(clienteCalls).toHaveLength(1);
    expect(conductorCalls).toHaveLength(4);

    expect(publish).toHaveBeenCalledTimes(1);
    const clienteLog = await repo.findByEventAndRecipient(eventoId, 'usr-cliente');
    const conductorLog = await repo.findByEventAndRecipient(eventoId, 'usr-conductor');
    const terceroLog = await repo.findByEventAndRecipient(eventoId, 'usr-tercero');

    expect(clienteLog?.status).toBe('SENT');
    expect(conductorLog?.status).toBe('FAILED');
    expect(conductorLog?.lastError).toBe('proveedor de notificaciones no disponible');
    expect(terceroLog?.status).toBe('FAILED');
    expect(terceroLog?.retryCount).toBe(0);
    expect(terceroLog?.lastError).toContain('No existe un medio de entrega disponible');
  });

  it('9. Colisión concurrente al persistir la misma entrega (P2002) se resuelve devolviendo el registro existente como duplicado', async () => {
    const eventoId = '99999999-9999-4999-8999-999999999999';
    const useCaseA = new SendNotificationUseCase(sender, repo);
    const useCaseB = new SendNotificationUseCase(sender, repo);

    // Simular dos procesos independientes (distintos inFlight Maps) llegando a create() tras findByEventAndRecipient = null
    let releaseFirstCreate!: () => void;
    const firstCreateGate = new Promise<void>((resolve) => {
      releaseFirstCreate = resolve;
    });
    const originalCreate = repo.create.bind(repo);
    let createCalls = 0;
    jest.spyOn(repo, 'create').mockImplementation(async (input) => {
      createCalls++;
      if (createCalls === 1) {
        await firstCreateGate;
      }
      return originalCreate(input);
    });

    const command = {
      channel: 'EMAIL' as any,
      recipient: 'cliente@ejemplo.com',
      recipientUserId: 'usr-race-1',
      subject: 'Viaje iniciado',
      content: 'Contenido',
    };

    const callA = useCaseA.execute(command, eventoId, false, true);
    await new Promise((resolve) => setImmediate(resolve));
    const callB = useCaseB.execute(command, eventoId, false, true);
    await new Promise((resolve) => setImmediate(resolve));
    releaseFirstCreate();

    const [resA, resB] = await Promise.all([callA, callB]);

    expect(repo.logs).toHaveLength(1);
    expect(resA.id).toBe(resB.id);
    expect(resA.status).toBe('SENT');
    expect(resB.status).toBe('SENT');
    expect([resA.duplicate, resB.duplicate]).toContain(true);
  });

  it('10. Dos solicitudes HTTP simultáneas con mismo eventoId y mismo contenido resuelven P2002 en ProcessedEvent sin 500 ni SMTP duplicado', async () => {
    const eventoId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const event: EventoEntradaDto = {
      eventoId,
      tipo: 'VIAJE_INICIADO',
      origen: 'M6',
      ocurridoEn: '2026-12-01T12:00:00Z',
      viajeId: 'trip-http-race-same',
      destinatarios: [
        { usuarioId: 'usr-race-cli', rol: 'CLIENTE', email: 'cliente-race@ejemplo.com' },
        { usuarioId: 'usr-race-drv', rol: 'CONDUCTOR' },
      ],
    };

    // Dos instancias independientes de EventsController compartiendo el mismo PostgreSQL (repo),
    // simulando dos workers/solicitudes concurrentes que pasan checkIdempotency y findProcessedEvent a la vez.
    const controllerA = new EventsController(
      notificationsService,
      issueReceiptUseCase as unknown as IssueReceiptUseCase,
    );
    const controllerB = new EventsController(
      notificationsService,
      issueReceiptUseCase as unknown as IssueReceiptUseCase,
    );

    let releaseFindBarrier!: () => void;
    const findBarrier = new Promise<void>((resolve) => {
      releaseFindBarrier = resolve;
    });
    const originalFind = repo.findProcessedEvent.bind(repo);
    let findCalls = 0;
    jest.spyOn(repo, 'findProcessedEvent').mockImplementation(async (id) => {
      findCalls++;
      if (findCalls <= 2) {
        if (findCalls === 2) {
          releaseFindBarrier();
        }
        await findBarrier;
      }
      return originalFind(id);
    });

    const createSpy = jest.spyOn(repo, 'createProcessedEvent');

    const [resA, resB] = await Promise.all([
      controllerA.recibirEvento(event),
      controllerB.recibirEvento(event),
    ]);

    // Ambas solicitudes intentaron crear ProcessedEvent (la 2da recibió P2002 y recuperó el registro existente)
    expect(createSpy).toHaveBeenCalledTimes(2);
    expect(resA).toEqual(resB);
    expect(resA.eventoId).toBe(eventoId);
    expect(repo.processedEvents.size).toBe(1);
    expect(repo.logs).toHaveLength(2);
    // Solo 1 envío SMTP real (para CLIENTE), sin duplicación por carrera
    expect(sender.send).toHaveBeenCalledTimes(1);
  });

  it('11. Dos solicitudes HTTP simultáneas con mismo eventoId y distinto contenido devuelven 422 de manera consistente ante P2002', async () => {
    const eventoId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const eventA: EventoEntradaDto = {
      eventoId,
      tipo: 'VIAJE_INICIADO',
      origen: 'M6',
      ocurridoEn: '2026-12-01T12:05:00Z',
      viajeId: 'trip-http-race-A',
      destinatarios: [
        { usuarioId: 'usr-race-a', rol: 'CLIENTE', email: 'cliente-a@ejemplo.com' },
      ],
    };
    const eventB: EventoEntradaDto = {
      ...eventA,
      viajeId: 'trip-http-race-B',
    };

    const controllerA = new EventsController(
      notificationsService,
      issueReceiptUseCase as unknown as IssueReceiptUseCase,
    );
    const controllerB = new EventsController(
      notificationsService,
      issueReceiptUseCase as unknown as IssueReceiptUseCase,
    );

    let releaseFindBarrier!: () => void;
    const findBarrier = new Promise<void>((resolve) => {
      releaseFindBarrier = resolve;
    });
    const originalFind = repo.findProcessedEvent.bind(repo);
    let findCalls = 0;
    jest.spyOn(repo, 'findProcessedEvent').mockImplementation(async (id) => {
      findCalls++;
      if (findCalls <= 2) {
        if (findCalls === 2) {
          releaseFindBarrier();
        }
        await findBarrier;
      }
      return originalFind(id);
    });

    const settled = await Promise.allSettled([
      controllerA.recibirEvento(eventA),
      controllerB.recibirEvento(eventB),
    ]);

    const fulfilled = settled.filter((r): r is PromiseFulfilledResult<any> => r.status === 'fulfilled');
    const rejected = settled.filter((r): r is PromiseRejectedResult => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(UnprocessableEntityException);
    expect(repo.processedEvents.size).toBe(1);
    expect(repo.logs).toHaveLength(1);
    expect(sender.send).toHaveBeenCalledTimes(1);
  });
});
