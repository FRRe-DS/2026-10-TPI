import { SendNotificationUseCase } from './send-notification.use-case';
import { NotificationLogRepositoryPort } from '../../domain/ports/notification-log.repository.port';
import { NotificationSenderPort } from '../../domain/ports/notification-sender.port';
import { NotificationChannelDto } from '../dto/send-notification.dto';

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
  });

  it('uses the queue retry schedule instead of retrying SMTP immediately', async () => {
    sender.send.mockRejectedValue(new Error('SMTP no disponible'));

    const result = await useCase.execute(dto, 'event-1', false, true);

    expect(sender.send).toHaveBeenCalledTimes(1);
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
