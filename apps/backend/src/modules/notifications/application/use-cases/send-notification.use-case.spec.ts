import { SendNotificationUseCase } from './send-notification.use-case';
import { NotificationLogRepositoryPort } from '../../domain/ports/notification-log.repository.port';
import { NotificationSenderPort } from '../../domain/ports/notification-sender.port';
import { NotificationChannelDto } from '../dto/send-notification.dto';
import { recordNotification, reportTelemetry, traceOperation } from '../../../../observability/telemetry';

jest.mock('../../../../observability/telemetry', () => ({
  traceOperation: jest.fn((_name, operation) => operation()),
  recordNotification: jest.fn(),
  reportTelemetry: jest.fn(),
}));

describe('SendNotificationUseCase', () => {
  let useCase: SendNotificationUseCase;
  let sender: jest.Mocked<NotificationSenderPort>;
  let logRepository: jest.Mocked<NotificationLogRepositoryPort>;

  const dto = {
    channel: NotificationChannelDto.EMAIL,
    recipient: 'pasajero@ejemplo.com',
    subject: 'Actualización del viaje',
    content: 'Tu conductor está en camino.',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    sender = { send: jest.fn() } as jest.Mocked<NotificationSenderPort>;
    logRepository = {
      create: jest.fn().mockResolvedValue({ id: 'notification-1' }),
      update: jest.fn().mockResolvedValue({ id: 'notification-1' }),
      findByEventId: jest.fn().mockResolvedValue(null),
      findMany: jest.fn(),
    } as jest.Mocked<NotificationLogRepositoryPort>;
    useCase = new SendNotificationUseCase(sender, logRepository);
  });

  it('envía el email y registra el estado SENT', async () => {
    const result = await useCase.execute(dto);

    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(sender.send).toHaveBeenCalledWith(dto);
    expect(logRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        ...dto,
        status: 'SENT',
        retryCount: 0,
        lastError: null,
      }),
    );
    expect(result).toEqual({ success: true, id: 'notification-1', status: 'SENT' });
    expect(recordNotification).toHaveBeenCalledTimes(1);
    expect(recordNotification).toHaveBeenCalledWith('accepted', false);
    expect(traceOperation).toHaveBeenCalledWith('notification.send', expect.any(Function));
    expect(traceOperation).toHaveBeenCalledWith('notification.smtp.send', expect.any(Function));
  });

  it('reintenta tres veces y registra FAILED cuando todos los envíos SMTP fallan', async () => {
    sender.send.mockRejectedValue(new Error('SMTP no disponible'));

    const result = await useCase.execute(dto);

    expect(sender.send).toHaveBeenCalledTimes(4);
    expect(logRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        ...dto,
        status: 'FAILED',
        retryCount: 3,
        lastError: 'SMTP no disponible',
      }),
    );
    expect(result).toEqual({ success: false, id: 'notification-1', status: 'FAILED' });
    expect(recordNotification).toHaveBeenCalledTimes(1);
    expect(recordNotification).toHaveBeenCalledWith('failed', true);
    expect(reportTelemetry).toHaveBeenCalledWith('ERROR', 'notification.delivery.failed');
    expect(JSON.stringify(jest.mocked(reportTelemetry).mock.calls)).not.toMatch(
      /SMTP no disponible|pasajero@ejemplo.com/,
    );
  });

  it('registra los reintentos usados si el envío finalmente tiene éxito', async () => {
    sender.send
      .mockRejectedValueOnce(new Error('SMTP temporalmente no disponible'))
      .mockResolvedValueOnce(undefined);

    const result = await useCase.execute(dto);

    expect(sender.send).toHaveBeenCalledTimes(2);
    expect(logRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        ...dto,
        status: 'SENT',
        retryCount: 1,
        lastError: null,
      }),
    );
    expect(result).toEqual({ success: true, id: 'notification-1', status: 'SENT' });
    expect(recordNotification).toHaveBeenCalledTimes(1);
    expect(recordNotification).toHaveBeenCalledWith('accepted', true);
  });

  it('counts a persisted unsupported channel as failed without an SMTP retry', async () => {
    await useCase.execute({ ...dto, channel: NotificationChannelDto.PUSH });

    expect(sender.send).not.toHaveBeenCalled();
    expect(recordNotification).toHaveBeenCalledTimes(1);
    expect(recordNotification).toHaveBeenCalledWith('failed', false);
  });

  it('does not count a committed result before persistence resolves', async () => {
    let finishCreate!: (record: { id: string }) => void;
    logRepository.create.mockImplementationOnce(() => new Promise((resolve) => {
      finishCreate = resolve;
    }));
    const operation = useCase.execute(dto);
    await new Promise((resolve) => setImmediate(resolve));
    expect(logRepository.create).toHaveBeenCalledTimes(1);
    expect(recordNotification).not.toHaveBeenCalled();
    finishCreate({ id: 'persisted' });
    await operation;
    expect(recordNotification).toHaveBeenCalledWith('accepted', false);
  });

  it.each(['SENT', 'PENDING'] as const)('does not count replay of an existing %s row', async (status) => {
    logRepository.findByEventId = jest.fn().mockResolvedValue({ id: 'existing', status });

    await expect(useCase.execute(dto, 'evt-replayed')).resolves.toMatchObject({ status, duplicate: true });

    expect(sender.send).not.toHaveBeenCalled();
    expect(logRepository.create).not.toHaveBeenCalled();
    expect(recordNotification).not.toHaveBeenCalled();
  });

  it('traces Rabbit sends but excludes them from the functional rates', async () => {
    await expect(useCase.execute(dto, undefined, true, true)).resolves.toMatchObject({
      id: 'notification-1', status: 'SENT',
    });

    expect(logRepository.create).toHaveBeenCalledTimes(1);
    expect(recordNotification).not.toHaveBeenCalled();
    expect(reportTelemetry).toHaveBeenCalledWith('INFO', 'notification.delivery.accepted');
  });

  it('traces a standalone manual retry without counting a direct completion', async () => {
    sender.send.mockRejectedValueOnce(new Error('SMTP no disponible'));

    await expect(useCase.execute(dto, undefined, true, false, true)).resolves.toEqual({
      success: true,
      id: 'notification-1',
      status: 'SENT',
    });

    expect(sender.send).toHaveBeenCalledTimes(2);
    expect(logRepository.create).toHaveBeenCalledTimes(1);
    expect(traceOperation).toHaveBeenCalledWith('notification.manual_retry', expect.any(Function));
    expect(recordNotification).not.toHaveBeenCalled();
  });

  it('updates a previously finalized event without counting another completion', async () => {
    logRepository.findByEventId.mockResolvedValue({
      ...dto,
      id: 'existing',
      eventId: 'evt-duplicate',
      status: 'FAILED',
      retryCount: 2,
      lastError: 'SMTP no disponible',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await expect(useCase.execute(dto, 'evt-duplicate', true)).resolves.toMatchObject({ status: 'SENT' });

    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(logRepository.create).not.toHaveBeenCalled();
    expect(logRepository.update).toHaveBeenCalledWith('existing', {
      status: 'SENT', retryCount: 3, lastError: null,
    });
    expect(recordNotification).not.toHaveBeenCalled();
  });

  it('does not count an SMTP acceptance when persistence fails', async () => {
    const failure = new Error('private persistence error');
    logRepository.create.mockRejectedValueOnce(failure);

    await expect(useCase.execute(dto)).rejects.toBe(failure);

    expect(recordNotification).not.toHaveBeenCalled();
    expect(reportTelemetry).toHaveBeenCalledWith('ERROR', 'notification.persistence.failed');
    expect(JSON.stringify(jest.mocked(reportTelemetry).mock.calls)).not.toContain('private');
  });

  it('uses the queue retry schedule instead of retrying SMTP immediately', async () => {
    sender.send.mockRejectedValue(new Error('SMTP no disponible'));

    const result = await useCase.execute(dto, 'event-1', false, true);

    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(recordNotification).not.toHaveBeenCalled();
    expect(reportTelemetry).toHaveBeenCalledWith('WARN', 'notification.delivery.pending');
    expect(logRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'event-1',
        status: 'PENDING',
        retryCount: 0,
        lastError: 'SMTP no disponible',
      }),
    );
    expect(result).toEqual({
      success: false,
      id: 'notification-1',
      status: 'PENDING',
      retryable: true,
    });
  });

  it('updates the existing event log when a queued email retry fails', async () => {
    const existingLog = {
      id: 'notification-1',
      eventId: 'event-1',
      ...dto,
      status: 'PENDING' as const,
      retryCount: 1,
      lastError: 'SMTP no disponible',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    logRepository.findByEventId.mockResolvedValue(existingLog);
    sender.send.mockRejectedValue(new Error('SMTP sigue sin responder'));

    const result = await useCase.execute(dto, 'event-1', true, true);

    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(logRepository.create).not.toHaveBeenCalled();
    expect(logRepository.update).toHaveBeenCalledWith('notification-1', {
      status: 'PENDING',
      retryCount: 2,
      lastError: 'SMTP sigue sin responder',
    });
    expect(result).toEqual({
      success: false,
      id: 'notification-1',
      status: 'PENDING',
      retryable: true,
    });
  });

  it('evita envíos duplicados cuando dos solicitudes con el mismo eventId se ejecutan concurrentemente', async () => {
    let resolveSend: () => void = () => {};
    const sendPromise = new Promise<void>((resolve) => {
      resolveSend = resolve;
    });
    sender.send.mockImplementation(() => sendPromise);

    const call1 = useCase.execute(dto, 'event-concurrent-1');
    // Permitir que el primer tick de findByEventId avance
    await new Promise((resolve) => setImmediate(resolve));
    const call2 = useCase.execute(dto, 'event-concurrent-1');

    resolveSend();
    const [res1, res2] = await Promise.all([call1, call2]);

    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(res1.success).toBe(true);
    expect(res2.success).toBe(true);
    expect([res1.duplicate, res2.duplicate]).toContain(true);
  });

  it('retorna duplicado de inmediato sin llamar al emisor si el evento ya fue enviado', async () => {
    const existingLog = {
      id: 'notification-already-sent',
      eventId: 'event-sent-1',
      ...dto,
      status: 'SENT' as const,
      retryCount: 0,
      lastError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    logRepository.findByEventId.mockResolvedValue(existingLog);

    const result = await useCase.execute(dto, 'event-sent-1');

    expect(sender.send).not.toHaveBeenCalled();
    expect(result).toEqual({
      success: true,
      id: 'notification-already-sent',
      status: 'SENT',
      duplicate: true,
      retryable: false,
    });
  });

  it('registra FAILED sin llamar a SMTP ni marcar como reintentable cuando el destinatario de EMAIL no tiene correo válido', async () => {
    const result = await useCase.execute(
      {
        channel: NotificationChannelDto.EMAIL,
        recipient: 'usr-sin-email',
        subject: 'Viaje iniciado',
        content: 'Tu viaje comenzó.',
      },
      'event-no-email',
      false,
      true,
    );

    expect(sender.send).not.toHaveBeenCalled();
    expect(logRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'event-no-email',
        channel: 'EMAIL',
        recipient: 'usr-sin-email',
        status: 'FAILED',
        retryCount: 0,
        lastError: expect.stringContaining('No existe un medio de entrega disponible'),
      }),
    );
    expect(result).toEqual({
      success: false,
      id: 'notification-1',
      status: 'FAILED',
      retryable: false,
    });
  });

  it('registra FAILED y retryable=false sin llamar a SMTP cuando se solicita canal PUSH sin proveedor configurado', async () => {
    const result = await useCase.execute(
      {
        channel: NotificationChannelDto.PUSH,
        recipient: 'usr-push-1',
        subject: 'Conductor asignado',
        content: 'Tu conductor está en camino.',
      },
      'event-push-1',
      false,
      true,
    );

    expect(sender.send).not.toHaveBeenCalled();
    expect(logRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'event-push-1',
        channel: 'PUSH',
        recipient: 'usr-push-1',
        status: 'FAILED',
        retryCount: 0,
        lastError: 'No hay un proveedor configurado para el canal PUSH.',
      }),
    );
    expect(result).toEqual({
      success: false,
      id: 'notification-1',
      status: 'FAILED',
      retryable: false,
    });
  });

  it('persiste el motivo explícito failureReason como error permanente sin reintentos', async () => {
    const reason =
      'No existe un medio de entrega disponible: el destinatario no informó email ni teléfono.';

    const result = await useCase.execute(
      {
        channel: NotificationChannelDto.EMAIL,
        recipient: 'usr-m6-1',
        subject: 'Viaje en curso',
        content: 'Hito informado por M6.',
        failureReason: reason,
      },
      'event-perm-fail',
      false,
      true,
    );

    expect(sender.send).not.toHaveBeenCalled();
    expect(logRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'event-perm-fail',
        recipient: 'usr-m6-1',
        status: 'FAILED',
        retryCount: 0,
        lastError: reason,
      }),
    );
    expect(result).toEqual({
      success: false,
      id: 'notification-1',
      status: 'FAILED',
      retryable: false,
    });
  });

  it('deduplica eventos ya registrados en FAILED cuando llegan nuevamente sin reintento manual', async () => {
    logRepository.findByEventId.mockResolvedValue({
      id: 'notification-failed-perm',
      eventId: 'event-failed-dup',
      channel: 'EMAIL',
      recipient: 'usr-m6-1',
      subject: 'Viaje en curso',
      content: 'Hito informado por M6.',
      status: 'FAILED',
      retryCount: 0,
      lastError: 'No existe un medio de entrega disponible: el destinatario no informó email ni teléfono.',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const result = await useCase.execute(
      {
        channel: NotificationChannelDto.EMAIL,
        recipient: 'usr-m6-1',
        subject: 'Viaje en curso',
        content: 'Hito informado por M6.',
      },
      'event-failed-dup',
      false,
      true,
    );

    expect(sender.send).not.toHaveBeenCalled();
    expect(logRepository.create).not.toHaveBeenCalled();
    expect(logRepository.update).not.toHaveBeenCalled();
    expect(result).toEqual({
      success: false,
      id: 'notification-failed-perm',
      status: 'FAILED',
      duplicate: true,
      retryable: false,
    });
  });
});
