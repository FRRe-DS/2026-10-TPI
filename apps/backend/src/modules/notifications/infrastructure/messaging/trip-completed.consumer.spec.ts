import { ConsumeMessage, Channel, ChannelModel } from 'amqplib';
import * as amqp from 'amqplib';
import { NotificationsService } from '../../application/notifications.service';
import { SendNotificationUseCase } from '../../application/use-cases/send-notification.use-case';
import { NotificationLogRepositoryPort } from '../../domain/ports/notification-log.repository.port';
import { NotificationSenderPort } from '../../domain/ports/notification-sender.port';
import { IssueReceiptUseCase } from '../../../documents/application/use-cases/issue-receipt.use-case';
import { TripCompletedConsumer } from './trip-completed.consumer';
import { getTraceHeaders, recordRabbit, traceOperation } from '../../../../observability/telemetry';

jest.mock('../../../../observability/telemetry', () => ({
  getTraceHeaders: jest.fn().mockReturnValue({}),
  recordRabbit: jest.fn(),
  reportTelemetry: jest.fn(),
  traceOperation: jest.fn((_name, operation) => operation()),
}));

describe('TripCompletedConsumer', () => {
  const rabbitVariables = [
    'RABBITMQ_URL',
    'RABBITMQ_QUEUE',
    'RABBITMQ_EXCHANGE',
    'RABBITMQ_EXCHANGE_TYPE',
    'RABBITMQ_DLX_EXCHANGE',
    'RABBITMQ_FAILED_QUEUE',
    'RABBITMQ_FAILED_ROUTING_KEY',
    'RABBITMQ_TRIP_COMPLETED_ROUTING_KEY',
    'RABBITMQ_RESERVATION_ROUTING_KEYS',
    'RABBITMQ_M6_EXCHANGE',
    'RABBITMQ_M6_EXCHANGE_TYPE',
    'RABBITMQ_M6_ROUTING_KEYS',
  ];
  const tripCompletedEvent = {
    eventId: 'evt-trip-1',
    eventType: 'trip.completed',
    timestamp: '2026-10-22T14:00:00Z',
    version: '1.0',
    data: {
      tripId: 'trip-123',
      passengerId: 'passenger-1',
      passengerEmail: 'pasajero@example.com',
      driverId: 'driver-1',
      driverName: 'Ana',
      totalFare: 4500.5,
      currency: 'ARS',
      origin: 'Origen',
      destination: 'Destino',
      completedAt: '2026-10-22T13:59:00Z',
    },
  };

  let originalEnvironment: Record<string, string | undefined>;
  let connect: jest.SpyInstance;
  let messageHandler: (message: ConsumeMessage | null) => void;
  let assertExchange: jest.Mock;
  let assertQueue: jest.Mock;
  let bindQueue: jest.Mock;
  let publish: jest.Mock;
  let sendToQueue: jest.Mock;
  let waitForConfirms: jest.Mock;
  let ack: jest.Mock;
  let nack: jest.Mock;
  let closeChannel: jest.Mock;
  let closeConnection: jest.Mock;
  let send: jest.Mock;
  let markFailed: jest.Mock;
  let registerReceipt: jest.Mock;
  let consumer: TripCompletedConsumer;

  const makeMessage = (payload: unknown): ConsumeMessage =>
    ({
      content: Buffer.from(JSON.stringify(payload)),
      fields: {},
      properties: {},
    }) as ConsumeMessage;

  beforeEach(() => {
    jest.clearAllMocks();
    originalEnvironment = Object.fromEntries(
      rabbitVariables.map((name) => [name, process.env[name]]),
    );
    process.env.RABBITMQ_URL = 'amqp://localhost:5672';
    process.env.RABBITMQ_QUEUE = 'notifications';
    process.env.RABBITMQ_EXCHANGE = 'mobility.events';
    process.env.RABBITMQ_EXCHANGE_TYPE = 'topic';
    process.env.RABBITMQ_DLX_EXCHANGE = 'notifications.dlx';
    process.env.RABBITMQ_FAILED_QUEUE = 'notifications.failed';
    process.env.RABBITMQ_FAILED_ROUTING_KEY = 'notifications.failed';
    process.env.RABBITMQ_TRIP_COMPLETED_ROUTING_KEY = 'trip.completed';

    assertExchange = jest.fn().mockResolvedValue(undefined);
    assertQueue = jest.fn().mockResolvedValue(undefined);
    bindQueue = jest.fn().mockResolvedValue(undefined);
    publish = jest.fn().mockReturnValue(true);
    sendToQueue = jest.fn().mockReturnValue(true);
    waitForConfirms = jest.fn().mockResolvedValue(undefined);
    ack = jest.fn();
    nack = jest.fn();
    closeChannel = jest.fn().mockResolvedValue(undefined);
    closeConnection = jest.fn().mockResolvedValue(undefined);
    const channel = {
      assertExchange,
      assertQueue,
      bindQueue,
      publish,
      sendToQueue,
      waitForConfirms,
      prefetch: jest.fn().mockResolvedValue(undefined),
      consume: jest.fn().mockImplementation(
        async (
          _queue: string,
          callback: (message: ConsumeMessage | null) => void,
        ) => {
          messageHandler = callback;
          return { consumerTag: 'consumer-1' };
        },
      ),
      ack,
      nack,
      close: closeChannel,
    } as unknown as Channel;
    const connection = {
      createConfirmChannel: jest.fn().mockResolvedValue(channel),
      on: jest.fn(),
      close: closeConnection,
    } as unknown as ChannelModel;
    connect = jest
      .spyOn(amqp, 'connect')
      .mockResolvedValue(connection);
    send = jest.fn().mockResolvedValue({
      success: true,
      id: 'notification-1',
      status: 'SENT',
    });
    markFailed = jest.fn().mockResolvedValue(undefined);
    registerReceipt = jest.fn().mockResolvedValue({
      receipt: {
        receiptCode: 'REC-2026-00001',
      },
    });
    consumer = new TripCompletedConsumer(
      {
        send,
        markFailed,
      } as unknown as NotificationsService,
      {
        execute: registerReceipt,
      } as unknown as IssueReceiptUseCase,
    );
  });

  afterEach(async () => {
    await consumer.onModuleDestroy();
    connect.mockRestore();
    rabbitVariables.forEach((name) => {
      const value = originalEnvironment[name];
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    });
  });

  it('binds the durable queue to trip.completed and sends a notification for the event', async () => {
    await consumer.onModuleInit();
    const message = makeMessage(tripCompletedEvent);

    messageHandler(message);
    await new Promise((resolve) => setImmediate(resolve));

    expect(connect).toHaveBeenCalledWith('amqp://localhost:5672');
    expect(assertExchange).toHaveBeenCalledWith('mobility.events', 'topic', {
      durable: true,
    });
    expect(assertExchange).toHaveBeenCalledWith(
      'notifications.dlx',
      'direct',
      { durable: true },
    );
    expect(assertQueue).toHaveBeenCalledWith('notifications', {
      durable: true,
    });
    expect(assertQueue).toHaveBeenCalledWith(
      'notifications.retry',
      expect.objectContaining({
        durable: true,
        arguments: {
          'x-message-ttl': 30000,
          'x-dead-letter-exchange': 'mobility.events',
          'x-dead-letter-routing-key': 'trip.completed',
        },
      }),
    );
    expect(assertQueue).toHaveBeenCalledWith('notifications.failed', {
      durable: true,
    });
    expect(bindQueue).toHaveBeenCalledWith(
      'notifications.failed',
      'notifications.dlx',
      'notifications.failed',
    );
    expect(bindQueue).toHaveBeenCalledWith(
      'notifications',
      'mobility.events',
      'trip.completed',
    );
    expect(send).toHaveBeenCalledWith(
      {
        channel: 'EMAIL',
        recipient: 'pasajero@example.com',
        recipientUserId: 'passenger-1',
        subject: 'Viaje finalizado: trip-123',
        content: expect.stringContaining('Comprobante emitido: REC-2026-00001.'),
        eventType: 'VIAJE_FINALIZADO',
        referenceId: 'trip-123',
        referenceType: 'TRIP',
      },
      'evt-trip-1',
      false,
      true,
    );
    expect(registerReceipt).toHaveBeenCalledWith({
      tripId: 'trip-123',
      passengerId: 'passenger-1',
      passengerEmail: 'pasajero@example.com',
      amount: 4500.5,
      currency: 'ARS',
      driverName: 'Ana',
    });
    expect(registerReceipt.mock.invocationCallOrder[0]).toBeLessThan(
      send.mock.invocationCallOrder[0],
    );
    expect(ack).toHaveBeenCalledWith(message);
    expect(send).toHaveBeenCalledWith(
      expect.any(Object),
      'evt-trip-1',
      false,
      true,
    );
  });

  it('creates the required durable queue and exchange by default', async () => {
    [
      'RABBITMQ_QUEUE',
      'RABBITMQ_EXCHANGE',
      'RABBITMQ_EXCHANGE_TYPE',
      'RABBITMQ_DLX_EXCHANGE',
      'RABBITMQ_FAILED_QUEUE',
      'RABBITMQ_FAILED_ROUTING_KEY',
      'RABBITMQ_TRIP_COMPLETED_ROUTING_KEY',
    ].forEach((name) => delete process.env[name]);

    await consumer.onModuleInit();

    expect(assertExchange).toHaveBeenCalledWith(
      'urban_mobility_events',
      'topic',
      { durable: true },
    );
    expect(assertQueue).toHaveBeenCalledWith('m8_notifications_queue', {
      durable: true,
    });
    expect(assertExchange).toHaveBeenCalledWith(
      'notifications.dlx',
      'direct',
      { durable: true },
    );
    expect(assertQueue).toHaveBeenCalledWith('notifications.failed', {
      durable: true,
    });
    expect(bindQueue).toHaveBeenCalledWith(
      'notifications.failed',
      'notifications.dlx',
      'notifications.failed',
    );
    [
      'trip.completed',
      'trip.assigned',
      'driver.arrived',
      'trip.cancelled',
      'reservation.created',
      'reservation.confirmed',
      'reservation.reminder',
      'payment.captured',
    ].forEach((routingKey) => {
      expect(bindQueue).toHaveBeenCalledWith(
        'm8_notifications_queue',
        'urban_mobility_events',
        routingKey,
      );
    });
  });

  it('retries trip.completed without sending email when receipt registration fails', async () => {
    registerReceipt.mockRejectedValue(new Error('Receipt storage unavailable'));
    await consumer.onModuleInit();
    const message = makeMessage(tripCompletedEvent);

    messageHandler(message);
    await new Promise((resolve) => setImmediate(resolve));

    expect(send).not.toHaveBeenCalled();
    expect(sendToQueue).toHaveBeenCalledWith(
      'notifications.retry',
      message.content,
      expect.objectContaining({
        headers: expect.objectContaining({
          'x-notification-retry-count': 1,
        }),
      }),
    );
    expect(ack).toHaveBeenCalledWith(message);
  });

  it('counts confirmed DLQ publications and propagates only the active trace header', async () => {
    await consumer.onModuleInit();
    const message = makeMessage({ eventType: 'trip.started' });
    const incoming = '00-0123456789abcdef0123456789abcdef-0123456789abcdef-01';
    const outgoing = '00-0123456789abcdef0123456789abcdef-0011223344556677-01';
    const originalHeaders = { traceparent: incoming, baggage: 'existing=value', 'x-existing': 1 };
    message.properties.headers = originalHeaders;
    message.properties.correlationId = 'flow-1';
    jest.mocked(getTraceHeaders).mockReturnValueOnce({ traceparent: outgoing });
    let confirm!: () => void;
    waitForConfirms.mockReturnValueOnce(new Promise<void>(resolve => { confirm = resolve; }));

    messageHandler(message);
    await new Promise(resolve => setImmediate(resolve));
    expect(traceOperation).toHaveBeenCalledWith('rabbit.notification.consume', expect.any(Function), {
      consumer: true, traceparent: incoming,
    });
    expect(publish).toHaveBeenCalledWith('notifications.dlx', 'notifications.failed', message.content,
      expect.objectContaining({ correlationId: 'flow-1', headers: {
        ...originalHeaders,
        traceparent: outgoing,
        'x-failure-reason': 'el payload no cumple un contrato canónico de viajes o reservas',
      } }));
    expect(message.properties.headers).toEqual({
      traceparent: incoming, baggage: 'existing=value', 'x-existing': 1,
    });
    expect(recordRabbit).not.toHaveBeenCalled();
    expect(ack).not.toHaveBeenCalled();
    confirm();
    await new Promise(resolve => setImmediate(resolve));
    expect(recordRabbit).toHaveBeenCalledWith('malformed');
    expect(ack).toHaveBeenCalledWith(message);
    expect(nack).not.toHaveBeenCalled();
  });

  it('counts requeue but not DLQ when publication fails', async () => {
    await consumer.onModuleInit();
    waitForConfirms.mockRejectedValueOnce(new Error('broker unavailable'));
    const message = makeMessage({ eventType: 'trip.started' });

    messageHandler(message);
    await new Promise(resolve => setImmediate(resolve));

    expect(recordRabbit).toHaveBeenCalledTimes(1);
    expect(recordRabbit).toHaveBeenCalledWith('requeued');
    expect(nack).toHaveBeenCalledWith(message, false, true);
    expect(nack.mock.invocationCallOrder[0]).toBeLessThan(
      jest.mocked(recordRabbit).mock.invocationCallOrder[0],
    );
    expect(ack).not.toHaveBeenCalled();
  });

  it('moves malformed events to the durable failed queue', async () => {
    await consumer.onModuleInit();
    const message = makeMessage({ eventType: 'trip.started' });

    messageHandler(message);
    await new Promise((resolve) => setImmediate(resolve));

    expect(send).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledWith(
      'notifications.dlx',
      'notifications.failed',
      message.content,
      expect.objectContaining({
        headers: expect.objectContaining({
          'x-failure-reason':
            'el payload no cumple un contrato canónico de viajes o reservas',
        }),
      }),
    );
    expect(ack).toHaveBeenCalledWith(message);
    expect(nack).not.toHaveBeenCalled();
  });

  it('schedules a provider failure for delayed retry', async () => {
    send.mockResolvedValue({
      success: false,
      id: 'notification-failed',
      status: 'FAILED',
      retryable: true,
    });
    await consumer.onModuleInit();
    const message = makeMessage(tripCompletedEvent);
    const incoming = '00-0123456789abcdef0123456789abcdef-0123456789abcdef-01';
    const outgoing = '00-0123456789abcdef0123456789abcdef-0011223344556677-01';
    message.properties.headers = { traceparent: incoming, 'x-existing': 1 };
    message.properties.correlationId = 'flow-1';
    jest.mocked(getTraceHeaders).mockReturnValueOnce({ traceparent: outgoing });
    let confirm!: () => void;
    waitForConfirms.mockReturnValueOnce(new Promise<void>((resolve) => { confirm = resolve; }));

    messageHandler(message);
    await new Promise((resolve) => setImmediate(resolve));

    expect(sendToQueue).toHaveBeenCalledWith(
      'notifications.retry',
      message.content,
      expect.objectContaining({
        correlationId: 'flow-1',
        headers: {
          traceparent: outgoing,
          'x-existing': 1,
          'x-notification-retry-count': 1,
        },
      }),
    );
    expect(message.properties.headers).toEqual({ traceparent: incoming, 'x-existing': 1 });
    expect(sendToQueue.mock.calls[0][2]).not.toHaveProperty('mandatory');
    expect(waitForConfirms).toHaveBeenCalled();
    expect(recordRabbit).not.toHaveBeenCalled();
    expect(ack).not.toHaveBeenCalled();

    confirm();
    await new Promise((resolve) => setImmediate(resolve));
    expect(recordRabbit).toHaveBeenCalledTimes(1);
    expect(recordRabbit).toHaveBeenCalledWith('retry');
    expect(ack).toHaveBeenCalledWith(message);
    expect(nack).not.toHaveBeenCalled();
  });

  it('uses 30s, 60s, and 120s retries before marking the DLQ event failed', async () => {
    send.mockResolvedValue({
      success: false,
      id: 'notification-failed',
      status: 'PENDING',
      retryable: true,
    });
    await consumer.onModuleInit();
    const messages = [0, 1, 2, 3].map((retryCount) => {
      const originalMessage = makeMessage(tripCompletedEvent);
      return {
        ...originalMessage,
        fields: { ...originalMessage.fields, routingKey: 'trip.completed' },
        properties: {
          ...originalMessage.properties,
          headers: { 'x-notification-retry-count': retryCount },
        },
      } as ConsumeMessage;
    });

    let finishMarkFailed!: () => void;
    markFailed.mockReturnValueOnce(new Promise<void>((resolve) => { finishMarkFailed = resolve; }));
    for (const message of messages) {
      messageHandler(message);
      await new Promise((resolve) => setImmediate(resolve));
    }

    expect(send).toHaveBeenCalledTimes(4);
    expect(assertQueue).toHaveBeenCalledWith(
      'notifications.retry',
      expect.objectContaining({
        durable: true,
        arguments: {
          'x-message-ttl': 30000,
          'x-dead-letter-exchange': 'mobility.events',
          'x-dead-letter-routing-key': 'trip.completed',
        },
      }),
    );
    expect(assertQueue).toHaveBeenCalledWith(
      'notifications.retry.attempt-2',
      expect.objectContaining({
        arguments: expect.objectContaining({ 'x-message-ttl': 60000 }),
      }),
    );
    expect(assertQueue).toHaveBeenCalledWith(
      'notifications.retry.attempt-3',
      expect.objectContaining({
        arguments: expect.objectContaining({ 'x-message-ttl': 120000 }),
      }),
    );
    expect(sendToQueue.mock.calls.map(([queue]) => queue)).toEqual([
      'notifications.retry',
      'notifications.retry.attempt-2',
      'notifications.retry.attempt-3',
    ]);
    expect(
      sendToQueue.mock.calls.map(
        ([, , options]) => options.headers['x-notification-retry-count'],
      ),
    ).toEqual([1, 2, 3]);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(
      'notifications.dlx',
      'notifications.failed',
      messages[3].content,
      expect.objectContaining({
        headers: expect.objectContaining({
          'x-notification-retry-count': 3,
          'x-failure-reason': 'proveedor de notificaciones no disponible',
        }),
      }),
    );
    expect(markFailed).toHaveBeenCalledWith(
      'evt-trip-1',
      'proveedor de notificaciones no disponible',
    );
    expect(waitForConfirms).toHaveBeenCalledTimes(4);
    expect(waitForConfirms.mock.invocationCallOrder[3]).toBeLessThan(
      markFailed.mock.invocationCallOrder[0],
    );
    expect(publish.mock.calls[0][3]).not.toHaveProperty('mandatory');
    expect(recordRabbit).not.toHaveBeenCalledWith('failed');
    expect(ack).not.toHaveBeenCalledWith(messages[3]);

    finishMarkFailed();
    await new Promise((resolve) => setImmediate(resolve));
    expect(jest.mocked(recordRabbit).mock.calls).toEqual([
      ['retry'], ['retry'], ['retry'], ['failed'],
    ]);
    expect(ack).toHaveBeenCalledTimes(4);
    expect(ack).toHaveBeenLastCalledWith(messages[3]);
  });

  it('processes another event while the failed event waits in its retry queue', async () => {
    send
      .mockResolvedValueOnce({
        success: false,
        id: 'notification-failed',
        status: 'FAILED',
        retryable: true,
      })
      .mockResolvedValueOnce({
        success: true,
        id: 'notification-2',
        status: 'SENT',
      });
    await consumer.onModuleInit();
    const failedMessage = makeMessage(tripCompletedEvent);
    const nextEvent = {
      ...tripCompletedEvent,
      eventId: 'evt-trip-2',
      data: { ...tripCompletedEvent.data, tripId: 'trip-456' },
    };
    const nextMessage = makeMessage(nextEvent);

    messageHandler(failedMessage);
    await new Promise((resolve) => setImmediate(resolve));
    messageHandler(nextMessage);
    await new Promise((resolve) => setImmediate(resolve));

    expect(sendToQueue).toHaveBeenCalledWith(
      'notifications.retry',
      failedMessage.content,
      expect.objectContaining({
        headers: expect.objectContaining({
          'x-notification-retry-count': 1,
        }),
      }),
    );
    expect(send).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ referenceId: 'trip-456' }),
      'evt-trip-2',
      false,
      true,
    );
    expect(ack).toHaveBeenCalledWith(failedMessage);
    expect(ack).toHaveBeenCalledWith(nextMessage);
    expect(jest.mocked(recordRabbit).mock.calls).toEqual([['retry'], ['processed']]);
    expect(ack.mock.invocationCallOrder[1]).toBeLessThan(
      jest.mocked(recordRabbit).mock.invocationCallOrder[1],
    );
  });

  it('doubles the delay for each subsequent retry attempt', async () => {
    send.mockResolvedValue({
      success: false,
      id: 'notification-failed',
      status: 'FAILED',
      retryable: true,
    });
    await consumer.onModuleInit();
    const originalMessage = makeMessage(tripCompletedEvent);
    const message = {
      ...originalMessage,
      fields: { ...originalMessage.fields, routingKey: 'trip.completed' },
      properties: {
        ...originalMessage.properties,
        headers: { 'x-notification-retry-count': 1 },
      },
    } as ConsumeMessage;

    messageHandler(message);
    await new Promise((resolve) => setImmediate(resolve));

    expect(assertQueue).toHaveBeenCalledWith(
      'notifications.retry.attempt-2',
      expect.objectContaining({
        durable: true,
        arguments: {
          'x-message-ttl': 60000,
          'x-dead-letter-exchange': 'mobility.events',
          'x-dead-letter-routing-key': 'trip.completed',
        },
      }),
    );
    expect(sendToQueue).toHaveBeenCalledWith(
      'notifications.retry.attempt-2',
      message.content,
      expect.objectContaining({
        headers: expect.objectContaining({
          'x-notification-retry-count': 2,
        }),
      }),
    );
    expect(ack).toHaveBeenCalledWith(message);
  });

  it('uses four times the base delay on the third retry attempt', async () => {
    send.mockResolvedValue({
      success: false,
      id: 'notification-failed',
      status: 'FAILED',
      retryable: true,
    });
    await consumer.onModuleInit();
    const originalMessage = makeMessage(tripCompletedEvent);
    const message = {
      ...originalMessage,
      fields: { ...originalMessage.fields, routingKey: 'trip.completed' },
      properties: {
        ...originalMessage.properties,
        headers: { 'x-notification-retry-count': 2 },
      },
    } as ConsumeMessage;

    messageHandler(message);
    await new Promise((resolve) => setImmediate(resolve));

    expect(assertQueue).toHaveBeenCalledWith(
      'notifications.retry.attempt-3',
      expect.objectContaining({
        durable: true,
        arguments: {
          'x-message-ttl': 120000,
          'x-dead-letter-exchange': 'mobility.events',
          'x-dead-letter-routing-key': 'trip.completed',
        },
      }),
    );
    expect(sendToQueue).toHaveBeenCalledWith(
      'notifications.retry.attempt-3',
      message.content,
      expect.objectContaining({
        headers: expect.objectContaining({
          'x-notification-retry-count': 3,
        }),
      }),
    );
    expect(ack).toHaveBeenCalledWith(message);
  });

  it('schedules database failures for delayed retry', async () => {
    send.mockRejectedValue(new Error('Database unavailable'));
    await consumer.onModuleInit();
    const message = makeMessage(tripCompletedEvent);

    messageHandler(message);
    await new Promise((resolve) => setImmediate(resolve));

    expect(sendToQueue).toHaveBeenCalledWith(
      'notifications.retry',
      message.content,
      expect.objectContaining({
        headers: expect.objectContaining({
          'x-notification-retry-count': 1,
        }),
      }),
    );
    expect(ack).toHaveBeenCalledWith(message);
    expect(nack).not.toHaveBeenCalled();
  });

  it('moves events to the failed queue after the configured retry limit', async () => {
    send.mockResolvedValue({
      success: false,
      id: 'notification-failed',
      status: 'PENDING',
      retryable: true,
    });
    await consumer.onModuleInit();
    const message = {
      ...makeMessage(tripCompletedEvent),
      properties: {
        ...makeMessage(tripCompletedEvent).properties,
        headers: { 'x-notification-retry-count': 3 },
      },
    } as ConsumeMessage;

    messageHandler(message);
    await new Promise((resolve) => setImmediate(resolve));

    expect(publish).toHaveBeenCalledWith(
      'notifications.dlx',
      'notifications.failed',
      message.content,
      expect.objectContaining({
        headers: expect.objectContaining({
          'x-notification-retry-count': 3,
          'x-failure-reason': 'proveedor de notificaciones no disponible',
        }),
      }),
    );
    expect(markFailed).toHaveBeenCalledWith(
      'evt-trip-1',
      'proveedor de notificaciones no disponible',
    );
    expect(waitForConfirms.mock.invocationCallOrder[0]).toBeLessThan(
      markFailed.mock.invocationCallOrder[0],
    );
    expect(ack).toHaveBeenCalledWith(message);
    expect(markFailed.mock.invocationCallOrder[0]).toBeLessThan(
      ack.mock.invocationCallOrder[0],
    );
  });

  it('binds reservation events and sends a reservation confirmation', async () => {
    await consumer.onModuleInit();
    const event = {
      eventId: 'evt-reservation-1',
      eventType: 'reservation.confirmed',
      timestamp: '2026-10-22T14:00:00Z',
      version: '1.0',
      data: {
        reservationId: 'reservation-123',
        passengerId: 'passenger-1',
        passengerEmail: 'pasajero@example.com',
        scheduledPickupTime: '2026-10-23T09:00:00Z',
        origin: 'Origen',
        destination: 'Destino',
        vehicleType: 'SEDAN',
        estimatedFare: 4500.5,
      },
    };
    const message = makeMessage(event);

    messageHandler(message);
    await new Promise((resolve) => setImmediate(resolve));

    expect(bindQueue).toHaveBeenCalledWith(
      'notifications',
      'mobility.events',
      'reservation.confirmed',
    );
    expect(assertQueue).toHaveBeenCalledWith(
      'notifications.retry.reservation.confirmed',
      expect.objectContaining({
        durable: true,
        arguments: {
          'x-message-ttl': 30000,
          'x-dead-letter-exchange': 'mobility.events',
          'x-dead-letter-routing-key': 'reservation.confirmed',
        },
      }),
    );
    expect(send).toHaveBeenCalledWith(
      {
        channel: 'EMAIL',
        recipient: 'pasajero@example.com',
        recipientUserId: 'passenger-1',
        subject: 'Reserva confirmada: reservation-123',
        content: expect.stringContaining('Origen'),
        eventType: 'RESERVA_CONFIRMADA',
        referenceId: 'reservation-123',
        referenceType: 'RESERVATION',
      },
      'evt-reservation-1',
      false,
      true,
    );
    expect(ack).toHaveBeenCalledWith(message);
  });

  it('maps reservation.created into the coordinated reservation notification', async () => {
    await consumer.onModuleInit();
    const message = makeMessage({
      eventId: 'evt-reservation-created',
      eventType: 'reservation.created',
      timestamp: '2026-10-22T14:00:00Z',
      version: '1.0',
      data: {
        reservationId: 'reservation-456',
        passengerId: 'passenger-2',
        passengerEmail: 'reserva@example.com',
        scheduledPickupTime: '2026-10-23T09:00:00Z',
        origin: 'Origen',
        destination: 'Destino',
        vehicleType: 'AUTO',
        estimatedFare: 3200,
      },
    });

    messageHandler(message);
    await new Promise((resolve) => setImmediate(resolve));

    expect(bindQueue).toHaveBeenCalledWith(
      'notifications',
      'mobility.events',
      'reservation.created',
    );
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'EMAIL',
        recipient: 'reserva@example.com',
        subject: 'Reserva creada: reservation-456',
        content: expect.stringContaining('Fecha programada:'),
        referenceId: 'reservation-456',
        referenceType: 'RESERVATION',
      }),
      'evt-reservation-created',
      false,
      true,
    );
    expect(ack).toHaveBeenCalledWith(message);
  });

  it('maps payment.captured into the coordinated payment notification', async () => {
    await consumer.onModuleInit();
    const message = makeMessage({
      eventId: 'evt-payment-captured',
      eventType: 'payment.captured',
      timestamp: '2026-10-22T14:00:00Z',
      version: '1.0',
      data: {
        paymentId: 'payment-456',
        userId: 'passenger-3',
        userEmail: 'pago@example.com',
        amount: 1800,
        currency: 'ARS',
        paymentMethod: 'CARD',
        capturedAt: '2026-10-22T13:59:00Z',
      },
    });

    messageHandler(message);
    await new Promise((resolve) => setImmediate(resolve));

    expect(bindQueue).toHaveBeenCalledWith(
      'notifications',
      'mobility.events',
      'payment.captured',
    );
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'EMAIL',
        recipient: 'pago@example.com',
        subject: 'Pago capturado: payment-456',
        content: expect.stringContaining('Método de pago: CARD'),
        referenceId: 'payment-456',
        referenceType: 'PAYMENT',
      }),
      'evt-payment-captured',
      false,
      true,
    );
    expect(ack).toHaveBeenCalledWith(message);
  });

  it('returns a failed reservation event to its matching routing key after the delay', async () => {
    send.mockResolvedValue({
      success: false,
      id: 'notification-failed',
      status: 'FAILED',
      retryable: true,
    });
    await consumer.onModuleInit();
    const message = {
      ...makeMessage({
        ...tripCompletedEvent,
        eventType: 'reservation.confirmed',
        data: {
          reservationId: 'reservation-123',
          passengerEmail: 'pasajero@example.com',
          scheduledPickupTime: '2026-10-23T09:00:00Z',
          origin: 'Origen',
          destination: 'Destino',
          vehicleType: 'SEDAN',
          estimatedFare: 4500.5,
        },
      }),
      fields: { routingKey: 'reservation.confirmed' },
    } as ConsumeMessage;

    messageHandler(message);
    await new Promise((resolve) => setImmediate(resolve));

    expect(sendToQueue).toHaveBeenCalledWith(
      'notifications.retry.reservation.confirmed',
      message.content,
      expect.objectContaining({
        headers: expect.objectContaining({
          'x-notification-retry-count': 1,
        }),
      }),
    );
    expect(ack).toHaveBeenCalledWith(message);
  });

  it('closes the RabbitMQ channel and connection during shutdown', async () => {
    await consumer.onModuleInit();
    await consumer.onModuleDestroy();

    expect(closeChannel).toHaveBeenCalled();
    expect(closeConnection).toHaveBeenCalled();
  });

  it('issues the receipt PDF automatically and attaches it when IssueReceiptUseCase is provided', async () => {
    const pdfBuffer = Buffer.from('%PDF-1.3\nauto\n%%EOF\n', 'latin1');
    const issueExecute = jest.fn().mockResolvedValue({
      receipt: {
        id: 'rec-auto-1',
        receiptCode: 'REC-2026-AUTO01',
        tripId: 'trip-123',
        passengerId: 'passenger-1',
        passengerEmail: 'pasajero@example.com',
        amount: 4500.5,
        currency: 'ARS',
        driverName: 'Ana',
        issuedAt: new Date('2026-10-22T14:00:00Z'),
      },
      pdf: pdfBuffer,
    });
    const consumerWithReceipts = new TripCompletedConsumer(
      { send } as unknown as NotificationsService,
      { execute: issueExecute } as unknown as IssueReceiptUseCase,
    );

    await consumerWithReceipts.onModuleInit();
    const message = makeMessage(tripCompletedEvent);
    messageHandler(message);
    await new Promise((resolve) => setImmediate(resolve));

    expect(issueExecute).toHaveBeenCalledWith({
      tripId: 'trip-123',
      passengerId: 'passenger-1',
      passengerEmail: 'pasajero@example.com',
      amount: 4500.5,
      currency: 'ARS',
      driverName: 'Ana',
    });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'EMAIL',
        recipient: 'pasajero@example.com',
        attachments: [
          {
            filename: 'comprobante-REC-2026-AUTO01.pdf',
            content: pdfBuffer,
            contentType: 'application/pdf',
          },
        ],
      }),
      'evt-trip-1',
      false,
      true,
    );
    expect(ack).toHaveBeenCalledWith(message);
    await consumerWithReceipts.onModuleDestroy();
  });

  it('issues and attaches PDF for EventoEntrada VIAJE_FINALIZADO and PAGO_CAPTURADO, skipping CONDUCTOR', async () => {
    const pdfBuffer = Buffer.from('%PDF-1.4\nevento\n%%EOF\n', 'latin1');
    const issueExecute = jest.fn().mockResolvedValue({
      receipt: {
        id: 'rec-evt-1',
        receiptCode: 'REC-2026-EVT01',
        tripId: 'trip-evt-1',
        passengerId: 'usr-1',
        passengerEmail: 'cliente@example.com',
        amount: 2500,
        currency: 'ARS',
        issuedAt: new Date('2026-11-28T10:00:00Z'),
      },
      pdf: pdfBuffer,
    });
    const unifiedConsumer = new TripCompletedConsumer(
      { send, markFailed } as unknown as NotificationsService,
      { execute: issueExecute } as unknown as IssueReceiptUseCase,
    );
    await unifiedConsumer.onModuleInit();

    const viajeFinalizadoMsg = makeMessage({
      eventoId: 'evt-coord-viaje-1',
      tipo: 'VIAJE_FINALIZADO',
      origen: 'M6',
      ocurridoEn: '2026-11-28T10:00:00Z',
      viajeId: 'trip-evt-1',
      destinatarios: [
        {
          usuarioId: 'usr-1',
          rol: 'CLIENTE',
          email: 'cliente@example.com',
          canalesPreferidos: ['EMAIL'],
        },
      ],
      detalle: {
        origen: 'Centro',
        destino: 'Aeropuerto',
        importe: { monto: 2500, moneda: 'ARS' },
      },
    });
    messageHandler(viajeFinalizadoMsg);
    await new Promise((resolve) => setImmediate(resolve));

    expect(issueExecute).toHaveBeenCalledWith({
      tripId: 'trip-evt-1',
      passengerId: 'usr-1',
      passengerEmail: 'cliente@example.com',
      amount: 2500,
      currency: 'ARS',
    });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'EMAIL',
        recipient: 'cliente@example.com',
        attachments: [
          expect.objectContaining({
            filename: 'comprobante-REC-2026-EVT01.pdf',
            content: pdfBuffer,
            contentType: 'application/pdf',
          }),
        ],
      }),
      'evt-coord-viaje-1',
      false,
      true,
    );
    expect(ack).toHaveBeenCalledWith(viajeFinalizadoMsg);

    issueExecute.mockClear();
    send.mockClear();

    const conductorMsg = makeMessage({
      eventoId: 'evt-coord-pago-conductor',
      tipo: 'PAGO_CAPTURADO',
      origen: 'M7',
      ocurridoEn: '2026-11-28T10:05:00Z',
      pagoId: 'pay-99',
      destinatarios: [
        {
          usuarioId: 'drv-1',
          rol: 'CONDUCTOR',
          email: 'conductor@example.com',
        },
      ],
      detalle: { importe: { monto: 1200, moneda: 'ARS' } },
    });
    messageHandler(conductorMsg);
    await new Promise((resolve) => setImmediate(resolve));

    expect(issueExecute).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(
      expect.not.objectContaining({ attachments: expect.anything() }),
      'evt-coord-pago-conductor',
      false,
      true,
    );
    await unifiedConsumer.onModuleDestroy();
  });

  it('degrades gracefully when receipt is registered but PDF generation fails (pdfError)', async () => {
    const issueExecute = jest.fn().mockResolvedValue({
      receipt: {
        id: 'rec-nopdf-1',
        receiptCode: 'REC-2026-NOPDF',
        tripId: 'trip-nopdf-1',
        passengerId: 'usr-nopdf',
        passengerEmail: 'nopdf@example.com',
        amount: 1900,
        currency: 'ARS',
        issuedAt: new Date('2026-11-28T10:10:00Z'),
      },
      pdf: undefined,
      pdfError: 'PDFKit buffer error',
    });
    const unifiedConsumer = new TripCompletedConsumer(
      { send, markFailed } as unknown as NotificationsService,
      { execute: issueExecute } as unknown as IssueReceiptUseCase,
    );
    await unifiedConsumer.onModuleInit();

    const msg = makeMessage({
      eventoId: 'evt-nopdf-1',
      tipo: 'PAGO_CAPTURADO',
      origen: 'M7',
      ocurridoEn: '2026-11-28T10:10:00Z',
      viajeId: 'trip-nopdf-1',
      pagoId: 'pay-nopdf-1',
      destinatarios: [
        { usuarioId: 'usr-nopdf', rol: 'CLIENTE', email: 'nopdf@example.com' },
      ],
      detalle: { importe: { monto: 1900, moneda: 'ARS' } },
    });
    messageHandler(msg);
    await new Promise((resolve) => setImmediate(resolve));

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        recipient: 'nopdf@example.com',
        content: expect.stringContaining('Comprobante emitido: REC-2026-NOPDF.'),
      }),
      'evt-nopdf-1',
      false,
      true,
    );
    expect(send.mock.calls[0][0].attachments).toBeUndefined();
    expect(ack).toHaveBeenCalledWith(msg);
    await unifiedConsumer.onModuleDestroy();
  });

  it('routes EventoEntrada VIAJE_FINALIZADO through exponential backoff (30s/60s/120s) and DLQ on persistent SMTP failure', async () => {
    send.mockResolvedValue({
      success: false,
      id: 'notif-fail',
      status: 'FAILED',
      retryable: true,
    });
    const pdfBuffer = Buffer.from('%PDF-1.4\nretry\n%%EOF\n', 'latin1');
    const issueExecute = jest.fn().mockResolvedValue({
      receipt: { receiptCode: 'REC-2026-RETRY' },
      pdf: pdfBuffer,
    });
    const unifiedConsumer = new TripCompletedConsumer(
      { send, markFailed } as unknown as NotificationsService,
      { execute: issueExecute } as unknown as IssueReceiptUseCase,
    );
    await unifiedConsumer.onModuleInit();

    const payload = {
      eventoId: 'evt-coord-retry-1',
      tipo: 'VIAJE_FINALIZADO',
      origen: 'M6',
      ocurridoEn: '2026-11-28T10:15:00Z',
      viajeId: 'trip-retry-1',
      destinatarios: [
        { usuarioId: 'usr-r', rol: 'CLIENTE', email: 'retry@example.com' },
      ],
      detalle: { importe: { monto: 3000, moneda: 'ARS' } },
    };

    for (const retryCount of [0, 1, 2, 3]) {
      const base = makeMessage(payload);
      const msg = {
        ...base,
        fields: { routingKey: 'trip.completed' },
        properties: { headers: { 'x-notification-retry-count': retryCount } },
      } as unknown as ConsumeMessage;
      messageHandler(msg);
      await new Promise((resolve) => setImmediate(resolve));
    }

    expect(sendToQueue.mock.calls.map(([q]) => q)).toEqual([
      'notifications.retry',
      'notifications.retry.attempt-2',
      'notifications.retry.attempt-3',
    ]);
    expect(publish).toHaveBeenCalledWith(
      'notifications.dlx',
      'notifications.failed',
      expect.any(Buffer),
      expect.objectContaining({
        headers: expect.objectContaining({
          'x-notification-retry-count': 3,
          'x-failure-reason': 'proveedor de notificaciones no disponible',
        }),
      }),
    );
    expect(markFailed).toHaveBeenCalledWith(
      'evt-coord-retry-1',
      'proveedor de notificaciones no disponible',
    );
    await unifiedConsumer.onModuleDestroy();
  });

  it('supports wildcard reservation.* routing keys without redundant individual bindings', async () => {
    process.env.RABBITMQ_RESERVATION_ROUTING_KEYS = 'reservation.*';
    await consumer.onModuleInit();

    expect(bindQueue).toHaveBeenCalledWith(
      'notifications',
      'mobility.events',
      'reservation.*',
    );
    expect(bindQueue).not.toHaveBeenCalledWith(
      'notifications',
      'mobility.events',
      'reservation.created',
    );
    expect(assertQueue).toHaveBeenCalledWith(
      'notifications.retry.reservation._',
      expect.objectContaining({
        durable: true,
        arguments: {
          'x-message-ttl': 30000,
          'x-dead-letter-exchange': 'mobility.events',
        },
      }),
    );
  });

  it('processes all 7 reservation event types through unified handleCoordinatedEvent', async () => {
    await consumer.onModuleInit();

    const reservationTestCases = [
      {
        eventType: 'reservation.created',
        expectedSubject: 'Reserva creada: res-created-1',
        extraData: { origin: 'A', destination: 'B', scheduledPickupTime: '2026-10-25T10:00:00Z', vehicleType: 'AUTO', estimatedFare: 2500, currency: 'ARS' },
      },
      {
        eventType: 'reservation.modified',
        expectedSubject: 'Reserva modificada: res-mod-1',
        extraData: { reason: 'Cambio de horario solicitado por pasajero' },
      },
      {
        eventType: 'reservation.confirmed',
        expectedSubject: 'Reserva confirmada: res-conf-1',
        extraData: { origin: 'C', destination: 'D', scheduledPickupTime: '2026-10-25T12:00:00Z' },
      },
      {
        eventType: 'reservation.reminder',
        expectedSubject: 'Recordatorio de reserva: res-rem-1',
        extraData: { scheduledPickupTime: '2026-10-25T14:00:00Z', minutesUntilPickup: 15 },
      },
      {
        eventType: 'reservation.activated',
        expectedSubject: 'Reserva activada: res-act-1',
        extraData: { reason: 'Viaje enviado a despacho para asignación' },
      },
      {
        eventType: 'reservation.cancelled',
        expectedSubject: 'Reserva cancelada: res-canc-1',
        extraData: { reason: 'Cancelada por el usuario', cancelledBy: 'PASSENGER' },
      },
      {
        eventType: 'reservation.expired',
        expectedSubject: 'Reserva vencida: res-exp-1',
        extraData: { reason: 'Sin conductor disponible en la zona' },
      },
    ];

    for (const tc of reservationTestCases) {
      send.mockClear();
      ack.mockClear();
      const eventId = `evt-${tc.eventType}`;
      const reservationId = tc.expectedSubject.split(': ')[1];
      const message = makeMessage({
        eventId,
        eventType: tc.eventType,
        timestamp: '2026-10-22T14:00:00Z',
        version: '1.0',
        data: {
          reservationId,
          passengerId: 'usr-p1',
          passengerEmail: 'pasajero@example.com',
          ...tc.extraData,
        },
      });

      messageHandler(message);
      await new Promise((resolve) => setImmediate(resolve));

      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({
          channel: 'EMAIL',
          recipient: 'pasajero@example.com',
          subject: tc.expectedSubject,
          referenceId: reservationId,
          referenceType: 'RESERVATION',
        }),
        eventId,
        false,
        true,
      );
      expect(ack).toHaveBeenCalledWith(message);
    }
  });

  it('processes direct EventoEntrada for reservations received via RabbitMQ', async () => {
    await consumer.onModuleInit();
    const directEvent = {
      eventoId: 'evt-direct-res-1',
      tipo: 'RESERVA_ACTIVADA',
      origen: 'M9',
      ocurridoEn: '2026-10-22T14:00:00Z',
      reservaId: 'res-direct-999',
      destinatarios: [
        {
          usuarioId: 'usr-direct-9',
          rol: 'CLIENTE',
          email: 'direct@example.com',
          canalesPreferidos: ['EMAIL'],
        },
      ],
      detalle: {
        origen: 'Av. Corrientes 1234',
        destino: 'Aeropuerto Jorge Newbery',
        motivo: 'Reserva despachada para búsqueda de conductor',
      },
    };

    const message = makeMessage(directEvent);
    messageHandler(message);
    await new Promise((resolve) => setImmediate(resolve));

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'EMAIL',
        recipient: 'direct@example.com',
        subject: 'Reserva activada: res-direct-999',
        referenceId: 'res-direct-999',
        referenceType: 'RESERVATION',
        content: expect.stringContaining('Av. Corrientes 1234'),
      }),
      'evt-direct-res-1',
      false,
      true,
    );
    expect(ack).toHaveBeenCalledWith(message);
  });

  it('deduplicates events when the same eventId is delivered a second time and acks cleanly', async () => {
    await consumer.onModuleInit();
    const event = {
      eventId: 'evt-res-dedup-1',
      eventType: 'reservation.created',
      timestamp: '2026-10-22T14:00:00Z',
      version: '1.0',
      data: {
        reservationId: 'res-dedup-1',
        passengerEmail: 'dedup@example.com',
      },
    };

    // First delivery
    send.mockResolvedValueOnce({
      success: true,
      id: 'notif-1',
      status: 'SENT',
    });
    const msg1 = makeMessage(event);
    messageHandler(msg1);
    await new Promise((resolve) => setImmediate(resolve));
    expect(send).toHaveBeenCalledTimes(1);
    expect(ack).toHaveBeenCalledWith(msg1);

    // Second delivery: notificationsService returns duplicate: true
    send.mockResolvedValueOnce({
      success: true,
      id: 'notif-1',
      status: 'SENT',
      duplicate: true,
    });
    const msg2 = makeMessage(event);
    messageHandler(msg2);
    await new Promise((resolve) => setImmediate(resolve));
    expect(send).toHaveBeenCalledTimes(2);
    expect(ack).toHaveBeenCalledWith(msg2);
  });

  it('routes transient failures of wildcard reservation events to the wildcard retry queue', async () => {
    process.env.RABBITMQ_RESERVATION_ROUTING_KEYS = 'reservation.*';
    send.mockResolvedValue({
      success: false,
      id: 'notif-fail',
      status: 'FAILED',
      retryable: true,
    });
    await consumer.onModuleInit();

    const message = {
      ...makeMessage({
        eventId: 'evt-wildcard-fail-1',
        eventType: 'reservation.confirmed',
        timestamp: '2026-10-22T14:00:00Z',
        version: '1.0',
        data: {
          reservationId: 'res-fail-1',
          passengerEmail: 'retry@example.com',
        },
      }),
      fields: { routingKey: 'reservation.confirmed' },
      properties: { headers: {} },
    } as unknown as ConsumeMessage;

    messageHandler(message);
    await new Promise((resolve) => setImmediate(resolve));

    expect(sendToQueue).toHaveBeenCalledWith(
      'notifications.retry.reservation._',
      message.content,
      expect.objectContaining({
        headers: expect.objectContaining({
          'x-notification-retry-count': 1,
        }),
      }),
    );
    expect(ack).toHaveBeenCalledWith(message);
  });

  it('rejects malformed reservation messages directly to the DLQ without endless retries', async () => {
    await consumer.onModuleInit();

    const malformedCases = [
      // Missing reservationId
      {
        eventId: 'evt-bad-1',
        eventType: 'reservation.created',
        timestamp: '2026-10-22T14:00:00Z',
        version: '1.0',
        data: { passengerEmail: 'ok@example.com' },
      },
      // Invalid email
      {
        eventId: 'evt-bad-2',
        eventType: 'reservation.created',
        timestamp: '2026-10-22T14:00:00Z',
        version: '1.0',
        data: { reservationId: 'res-1', passengerEmail: 'not-an-email' },
      },
      // Missing version / timestamp
      {
        eventId: 'evt-bad-3',
        eventType: 'reservation.confirmed',
        data: { reservationId: 'res-1', passengerEmail: 'ok@example.com' },
      },
    ];

    for (const badPayload of malformedCases) {
      publish.mockClear();
      ack.mockClear();
      const msg = makeMessage(badPayload);
      messageHandler(msg);
      await new Promise((resolve) => setImmediate(resolve));

      expect(publish).toHaveBeenCalledWith(
        'notifications.dlx',
        'notifications.failed',
        msg.content,
        expect.objectContaining({
          headers: expect.objectContaining({
            'x-failure-reason': expect.stringContaining('contrato'),
          }),
        }),
      );
      expect(ack).toHaveBeenCalledWith(msg);
      expect(send).not.toHaveBeenCalled();
    }
  });

  it('persists FAILED without synthetic email or retries when EventoEntrada from M6 has no email or phone', async () => {
    const sender: jest.Mocked<NotificationSenderPort> = {
      send: jest.fn(),
    } as jest.Mocked<NotificationSenderPort>;
    const persistedLogs = new Map<string, any>();
    let seq = 0;
    const logRepo: jest.Mocked<NotificationLogRepositoryPort> = {
      create: jest.fn().mockImplementation(async (data) => {
        seq++;
        const record = {
          id: `notif-m6-failed-${seq}`,
          ...data,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        if (data.eventId && data.recipientUserId) {
          persistedLogs.set(`${data.eventId}::${data.recipientUserId}`, record);
        }
        return { id: record.id };
      }),
      update: jest.fn().mockResolvedValue({ id: 'notif-m6-failed-1' }),
      findByEventId: jest.fn().mockResolvedValue(null),
      findByEventAndRecipient: jest
        .fn()
        .mockImplementation(
          async (eventId, recipientUserId) =>
            persistedLogs.get(`${eventId}::${recipientUserId}`) ?? null,
        ),
      findMany: jest.fn(),
    } as jest.Mocked<NotificationLogRepositoryPort>;

    const realUseCase = new SendNotificationUseCase(sender, logRepo);
    const realService = new NotificationsService(realUseCase, logRepo);
    const realConsumer = new TripCompletedConsumer(realService);

    await realConsumer.onModuleInit();

    const m6EventWithoutContact = {
      eventoId: 'evt-m6-no-contact-1',
      tipo: 'VIAJE_INICIADO',
      origen: 'M6',
      ocurridoEn: '2026-11-30T12:00:00Z',
      viajeId: 'trip-m6-001',
      destinatarios: [
        { usuarioId: 'usr-cliente-m6', rol: 'CLIENTE' },
        { usuarioId: 'usr-conductor-m6', rol: 'CONDUCTOR' },
      ],
    };

    const msg = makeMessage(m6EventWithoutContact);
    messageHandler(msg);
    await new Promise((resolve) => setImmediate(resolve));

    expect(sender.send).not.toHaveBeenCalled();
    expect(logRepo.create).toHaveBeenCalledTimes(2);
    expect(logRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'evt-m6-no-contact-1',
        recipientUserId: 'usr-cliente-m6',
        channel: 'EMAIL',
        recipient: 'usr-cliente-m6',
        status: 'FAILED',
        retryCount: 0,
        lastError: expect.stringContaining('No existe un medio de entrega disponible'),
      }),
    );
    expect(logRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'evt-m6-no-contact-1',
        recipientUserId: 'usr-conductor-m6',
        channel: 'EMAIL',
        recipient: 'usr-conductor-m6',
        status: 'FAILED',
        retryCount: 0,
        lastError: expect.stringContaining('No existe un medio de entrega disponible'),
      }),
    );
    for (const [created] of logRepo.create.mock.calls) {
      expect(created.recipient).not.toContain('@notificaciones.m8.local');
    }
    expect(sendToQueue).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(ack).toHaveBeenCalledWith(msg);

    // Segunda entrega duplicada: se deduplica sin reintentos ni nuevas escrituras
    const duplicateMsg = makeMessage(m6EventWithoutContact);
    messageHandler(duplicateMsg);
    await new Promise((resolve) => setImmediate(resolve));

    expect(sender.send).not.toHaveBeenCalled();
    expect(logRepo.create).toHaveBeenCalledTimes(2);
    expect(logRepo.update).not.toHaveBeenCalled();
    expect(sendToQueue).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(ack).toHaveBeenCalledWith(duplicateMsg);

    await realConsumer.onModuleDestroy();
  });

  it('persists FAILED without simulating PUSH delivery or retrying when canalesPreferidos is PUSH', async () => {
    const sender: jest.Mocked<NotificationSenderPort> = {
      send: jest.fn(),
    } as jest.Mocked<NotificationSenderPort>;
    const logRepo: jest.Mocked<NotificationLogRepositoryPort> = {
      create: jest.fn().mockResolvedValue({ id: 'notif-push-failed-1' }),
      update: jest.fn(),
      findByEventId: jest.fn().mockResolvedValue(null),
      findMany: jest.fn(),
    } as jest.Mocked<NotificationLogRepositoryPort>;

    const realUseCase = new SendNotificationUseCase(sender, logRepo);
    const realService = new NotificationsService(realUseCase, logRepo);
    const realConsumer = new TripCompletedConsumer(realService);

    await realConsumer.onModuleInit();

    const msg = makeMessage({
      eventoId: 'evt-m6-push-1',
      tipo: 'VIAJE_ARRIBO_CONDUCTOR',
      origen: 'M6',
      ocurridoEn: '2026-11-30T12:05:00Z',
      viajeId: 'trip-m6-push-1',
      destinatarios: [
        {
          usuarioId: 'usr-push-m6',
          rol: 'CLIENTE',
          canalesPreferidos: ['PUSH'],
        },
      ],
    });

    messageHandler(msg);
    await new Promise((resolve) => setImmediate(resolve));

    expect(sender.send).not.toHaveBeenCalled();
    expect(logRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'evt-m6-push-1',
        channel: 'PUSH',
        recipient: 'usr-push-m6',
        status: 'FAILED',
        retryCount: 0,
        lastError: 'No hay un proveedor configurado para el canal PUSH.',
      }),
    );
    expect(sendToQueue).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(ack).toHaveBeenCalledWith(msg);

    await realConsumer.onModuleDestroy();
  });

  it('falls back to real EMAIL when canalesPreferidos is [PUSH, EMAIL] and recipient has a valid email', async () => {
    const sender: jest.Mocked<NotificationSenderPort> = {
      send: jest.fn().mockResolvedValue(undefined),
    } as jest.Mocked<NotificationSenderPort>;
    const logRepo: jest.Mocked<NotificationLogRepositoryPort> = {
      create: jest.fn().mockResolvedValue({ id: 'notif-fallback-1' }),
      update: jest.fn(),
      findByEventId: jest.fn().mockResolvedValue(null),
      findMany: jest.fn(),
    } as jest.Mocked<NotificationLogRepositoryPort>;

    const realUseCase = new SendNotificationUseCase(sender, logRepo);
    const realService = new NotificationsService(realUseCase, logRepo);
    const realConsumer = new TripCompletedConsumer(realService);

    await realConsumer.onModuleInit();

    const msg = makeMessage({
      eventoId: 'evt-m6-push-email-1',
      tipo: 'VIAJE_INICIADO',
      origen: 'M6',
      ocurridoEn: '2026-11-30T12:10:00Z',
      viajeId: 'trip-m6-fallback-1',
      destinatarios: [
        {
          usuarioId: 'usr-fallback-m6',
          rol: 'CLIENTE',
          email: 'real.pasajero@example.com',
          canalesPreferidos: ['PUSH', 'EMAIL'],
        },
      ],
    });

    messageHandler(msg);
    await new Promise((resolve) => setImmediate(resolve));

    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(sender.send).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'EMAIL',
        recipient: 'real.pasajero@example.com',
      }),
    );
    expect(logRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'evt-m6-push-email-1',
        channel: 'EMAIL',
        recipient: 'real.pasajero@example.com',
        status: 'SENT',
        retryCount: 0,
        lastError: null,
      }),
    );
    expect(ack).toHaveBeenCalledWith(msg);

    await realConsumer.onModuleDestroy();
  });

  describe('Compatibilidad RabbitMQ M6 G12 (m6.events + EventEnvelope nativo)', () => {
    it('declara el exchange m6.events y vincula sus 5 routing keys sin romper el exchange principal ni M9', async () => {
      await consumer.onModuleInit();

      expect(assertExchange).toHaveBeenCalledWith('mobility.events', 'topic', {
        durable: true,
      });
      expect(assertExchange).toHaveBeenCalledWith('m6.events', 'topic', {
        durable: true,
      });
      for (const key of [
        'trip.created',
        'trip.arrived',
        'trip.started',
        'trip.completed',
        'trip.cancelled',
      ]) {
        expect(bindQueue).toHaveBeenCalledWith('notifications', 'm6.events', key);
      }
      // M9 sigue vinculado al exchange principal
      expect(bindQueue).toHaveBeenCalledWith(
        'notifications',
        'mobility.events',
        'reservation.created',
      );
    });

    it('permite personalizar o deshabilitar el exchange de M6 mediante variables de entorno', async () => {
      process.env.RABBITMQ_M6_EXCHANGE = '';
      await consumer.onModuleInit();

      expect(assertExchange).not.toHaveBeenCalledWith(
        'm6.events',
        expect.anything(),
        expect.anything(),
      );
      expect(bindQueue).not.toHaveBeenCalledWith(
        'notifications',
        'm6.events',
        expect.anything(),
      );
    });

    it('procesa DriverArrived, TripStarted, TripCompleted (sin importe ni comprobante) y TripCancelled con CLIENTE y CONDUCTOR', async () => {
      const sender: jest.Mocked<NotificationSenderPort> = {
        send: jest.fn(),
      } as jest.Mocked<NotificationSenderPort>;
      const persistedLogs = new Map<string, any>();
      const processedEvents = new Map<string, any>();
      let seq = 0;
      const logRepo: jest.Mocked<NotificationLogRepositoryPort> = {
        create: jest.fn().mockImplementation(async (data) => {
          seq++;
          const record = {
            id: `notif-m6-native-${seq}`,
            ...data,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          if (data.eventId && data.recipientUserId) {
            persistedLogs.set(`${data.eventId}::${data.recipientUserId}`, record);
          }
          return { id: record.id };
        }),
        update: jest.fn(),
        findByEventId: jest.fn().mockResolvedValue(null),
        findByEventAndRecipient: jest
          .fn()
          .mockImplementation(
            async (eventId, recipientUserId) =>
              persistedLogs.get(`${eventId}::${recipientUserId}`) ?? null,
          ),
        findAllByEventId: jest.fn().mockImplementation(async (eventId) =>
          Array.from(persistedLogs.values()).filter((l) => l.eventId === eventId),
        ),
        findProcessedEvent: jest
          .fn()
          .mockImplementation(async (eventId) => processedEvents.get(eventId) ?? null),
        createProcessedEvent: jest.fn().mockImplementation(async (ev) => {
          const rec = { ...ev, receivedAt: ev.receivedAt ?? new Date() };
          processedEvents.set(ev.eventId, rec);
          return rec;
        }),
        findMany: jest.fn(),
      } as jest.Mocked<NotificationLogRepositoryPort>;

      const receiptExecute = jest.fn();
      const realUseCase = new SendNotificationUseCase(sender, logRepo);
      const realService = new NotificationsService(realUseCase, logRepo);
      const m6Consumer = new TripCompletedConsumer(
        realService,
        { execute: receiptExecute } as unknown as IssueReceiptUseCase,
      );
      await m6Consumer.onModuleInit();

      const cases = [
        {
          routingKey: 'trip.arrived',
          envelope: {
            eventId: '10000000-0000-4000-8000-000000000001',
            eventType: 'DriverArrived',
            eventVersion: 1,
            occurredAt: '2026-11-30T15:00:00Z',
            tripId: 'trip-m6-native-1',
            payload: { clientId: 'cli-1', driverId: 'drv-1' },
          },
          expectedContentPart: 'VIAJE_ARRIBO_CONDUCTOR',
        },
        {
          routingKey: 'trip.started',
          envelope: {
            eventId: '10000000-0000-4000-8000-000000000002',
            eventType: 'TripStarted',
            eventVersion: 1,
            occurredAt: '2026-11-30T15:05:00Z',
            tripId: 'trip-m6-native-1',
            payload: { clientId: 'cli-1', driverId: 'drv-1' },
          },
          expectedContentPart: 'VIAJE_INICIADO',
        },
        {
          routingKey: 'trip.completed',
          envelope: {
            eventId: '10000000-0000-4000-8000-000000000003',
            eventType: 'TripCompleted',
            eventVersion: 1,
            occurredAt: '2026-11-30T15:20:00Z',
            tripId: 'trip-m6-native-1',
            payload: {
              clientId: 'cli-1',
              driverId: 'drv-1',
              vehicleId: 'veh-1',
              vehicleType: 'AUTO',
              closure: { distanceKm: 4.2, durationSeconds: 900 },
              startedAt: '2026-11-30T15:05:00Z',
              completedAt: '2026-11-30T15:20:00Z',
              durationMinutes: 15,
            },
          },
          expectedContentPart: 'Tipo de vehículo: AUTO.',
        },
        {
          routingKey: 'trip.cancelled',
          envelope: {
            eventId: '10000000-0000-4000-8000-000000000004',
            eventType: 'TripCancelled',
            eventVersion: 1,
            occurredAt: '2026-11-30T15:25:00Z',
            tripId: 'trip-m6-native-2',
            payload: {
              requestId: 'req-2',
              clientId: 'cli-2',
              driverId: 'drv-2',
              cancelledBy: 'CLIENT',
              reason: 'CHANGE_OF_PLANS',
              detail: 'Se reprograma',
              previousState: 'PENDING_ARRIVAL',
              requiresRedispatch: false,
              secondsSinceCreation: 40,
            },
          },
          expectedContentPart: 'Cancelado por CLIENT - CHANGE_OF_PLANS: Se reprograma',
        },
      ];

      for (const tc of cases) {
        const msg = {
          ...makeMessage(tc.envelope),
          fields: { exchange: 'm6.events', routingKey: tc.routingKey },
        } as unknown as ConsumeMessage;
        messageHandler(msg);
        await new Promise((resolve) => setImmediate(resolve));
        await new Promise((resolve) => setImmediate(resolve));

        const eventLogs = Array.from(persistedLogs.values()).filter(
          (l) => l.eventId === tc.envelope.eventId,
        );
        expect(eventLogs).toHaveLength(2);
        expect(eventLogs.map((l) => l.recipientUserId).sort()).toEqual([
          tc.envelope.payload.clientId,
          tc.envelope.payload.driverId,
        ].sort());
        for (const l of eventLogs) {
          expect(l.status).toBe('FAILED');
          expect(l.recipient).not.toContain('@notificaciones.m8.local');
          expect(l.content).toContain(tc.expectedContentPart);
        }
        expect(ack).toHaveBeenCalledWith(msg);
      }

      // TripCompleted sin importe NO inventa monto ni emite comprobante
      expect(receiptExecute).not.toHaveBeenCalled();
      expect(sender.send).not.toHaveBeenCalled();
      expect(sendToQueue).not.toHaveBeenCalled();
      expect(publish).not.toHaveBeenCalled();

      // Reentrega del mismo evento DriverArrived: sin duplicados ni escrituras extra
      const redelivered = {
        ...makeMessage(cases[0].envelope),
        fields: { exchange: 'm6.events', routingKey: 'trip.arrived' },
      } as unknown as ConsumeMessage;
      messageHandler(redelivered);
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));

      expect(logRepo.create).toHaveBeenCalledTimes(8); // 4 eventos * 2 destinatarios
      expect(ack).toHaveBeenCalledWith(redelivered);

      await m6Consumer.onModuleDestroy();
    });

    it('omite explícitamente TripCreated válido sin emitir notificaciones ni enviarlo a DLQ', async () => {
      await consumer.onModuleInit();

      const msg = {
        ...makeMessage({
          eventId: '10000000-0000-4000-8000-000000000010',
          eventType: 'TripCreated',
          eventVersion: 1,
          occurredAt: '2026-11-30T15:00:00Z',
          tripId: 'trip-m6-created-1',
          payload: {
            requestId: 'req-10',
            clientId: 'cli-10',
            driverId: 'drv-10',
            vehicleId: 'veh-10',
            vehicleType: 'AUTO',
            reservationId: null,
            originLatitude: -27.45,
            originLongitude: -58.98,
            destinationLatitude: -27.46,
            destinationLongitude: -58.99,
          },
        }),
        fields: { exchange: 'm6.events', routingKey: 'trip.created' },
      } as unknown as ConsumeMessage;

      messageHandler(msg);
      await new Promise((resolve) => setImmediate(resolve));

      expect(send).not.toHaveBeenCalled();
      expect(registerReceipt).not.toHaveBeenCalled();
      expect(sendToQueue).not.toHaveBeenCalled();
      expect(publish).not.toHaveBeenCalled();
      expect(ack).toHaveBeenCalledWith(msg);
    });

    it('envía a DLQ un sobre nativo de M6 malformado sin reintentos', async () => {
      await consumer.onModuleInit();

      const invalidMsg = {
        ...makeMessage({
          eventId: '10000000-0000-4000-8000-000000000099',
          eventType: 'TripCancelled',
          eventVersion: 1,
          occurredAt: '2026-11-30T15:30:00Z',
          tripId: 'trip-bad-m6',
          payload: {
            clientId: 'cli-99',
            // falta driverId y reason
          },
        }),
        fields: { exchange: 'm6.events', routingKey: 'trip.cancelled' },
      } as unknown as ConsumeMessage;

      messageHandler(invalidMsg);
      await new Promise((resolve) => setImmediate(resolve));

      expect(send).not.toHaveBeenCalled();
      expect(sendToQueue).not.toHaveBeenCalled();
      expect(publish).toHaveBeenCalledWith(
        'notifications.dlx',
        'notifications.failed',
        invalidMsg.content,
        expect.objectContaining({
          headers: expect.objectContaining({
            'x-failure-reason': expect.stringContaining('M6'),
          }),
        }),
      );
      expect(ack).toHaveBeenCalledWith(invalidMsg);
    });

    it('enruta reintentos transitorios de mensajes provenientes de m6.events hacia la cola de retry de m6.events', async () => {
      send.mockRejectedValue(new Error('DB temporalmente caída'));
      await consumer.onModuleInit();

      const msg = {
        ...makeMessage({
          eventId: '10000000-0000-4000-8000-000000000055',
          eventType: 'DriverArrived',
          eventVersion: 1,
          occurredAt: '2026-11-30T15:00:00Z',
          tripId: 'trip-m6-retry',
          payload: { clientId: 'cli-55', driverId: 'drv-55' },
        }),
        fields: { exchange: 'm6.events', routingKey: 'trip.arrived' },
        properties: { headers: {} },
      } as unknown as ConsumeMessage;

      messageHandler(msg);
      await new Promise((resolve) => setImmediate(resolve));

      expect(sendToQueue).toHaveBeenCalledWith(
        'notifications.retry.m6.trip.arrived',
        msg.content,
        expect.objectContaining({
          headers: expect.objectContaining({
            'x-notification-retry-count': 1,
          }),
        }),
      );
      expect(ack).toHaveBeenCalledWith(msg);
    });
  });

});
