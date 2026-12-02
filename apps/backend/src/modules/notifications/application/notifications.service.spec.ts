import { BadRequestException } from '@nestjs/common';
import { NotificationsService } from './notifications.service';
import { SendNotificationUseCase } from './use-cases/send-notification.use-case';
import { NotificationLogRepositoryPort } from '../domain/ports/notification-log.repository.port';
import { NotificationChannelDto, SendNotificationDto } from './dto/send-notification.dto';

describe('NotificationsService', () => {
  let service: NotificationsService;
  let useCaseMock: jest.Mocked<SendNotificationUseCase>;
  let repoMock: jest.Mocked<NotificationLogRepositoryPort>;

  const notification: SendNotificationDto = {
    channel: NotificationChannelDto.EMAIL,
    recipient: 'pasajero@ejemplo.com',
    subject: 'Tu conductor está en camino',
    content: 'El conductor llegará en 3 minutos.',
  };

  beforeEach(() => {
    useCaseMock = {
      execute: jest.fn().mockResolvedValue({
        success: true,
        id: 'notification-1',
        status: 'SENT',
      }),
    } as unknown as jest.Mocked<SendNotificationUseCase>;

    repoMock = {
      create: jest.fn(),
      update: jest.fn(),
      findByEventId: jest.fn(),
      findMany: jest.fn().mockResolvedValue([
        { id: 'log-1', recipient: 'pasajero@ejemplo.com', status: 'SENT' },
      ]),
    } as unknown as jest.Mocked<NotificationLogRepositoryPort>;

    service = new NotificationsService(useCaseMock, repoMock);
  });

  it('delega el envío a SendNotificationUseCase con la política de reintentos seleccionada', async () => {
    const result = await service.send(notification, 'event-1', true, true);

    expect(useCaseMock.execute).toHaveBeenCalledWith(
      notification,
      'event-1',
      true,
      true,
    );
    expect(result).toEqual({
      success: true,
      id: 'notification-1',
      status: 'SENT',
    });
  });

  it('identifies a standalone manual retry without deferring SMTP retries', async () => {
    const log = {
      ...notification,
      id: 'notification-1',
      eventId: null,
      status: 'FAILED' as const,
      retryCount: 3,
      lastError: 'SMTP no disponible',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    repoMock.findMany.mockResolvedValueOnce([log]);

    await expect(service.retry(log.id)).resolves.toMatchObject({ status: 'SENT' });

    expect(useCaseMock.execute).toHaveBeenCalledWith(
      expect.objectContaining(notification),
      undefined,
      true,
      false,
      true,
    );
  });

  it('obtiene los logs filtrando por destinatario y estado válido', async () => {
    const logs = await service.getLogs('pasajero@ejemplo.com', 'SENT');

    expect(repoMock.findMany).toHaveBeenCalledWith({
      recipient: 'pasajero@ejemplo.com',
      status: 'SENT',
    });
    expect(logs).toHaveLength(1);
  });

  it('rechaza estados de notificación inválidos en getLogs con BadRequestException', async () => {
    await expect(service.getLogs(undefined, 'INVALID_STATUS')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('marca como FALLIDA una notificación pendiente al agotarse los reintentos', async () => {
    repoMock.findByEventId.mockResolvedValue({
      id: 'notification-1',
      eventId: 'event-1',
      channel: 'EMAIL',
      recipient: notification.recipient,
      subject: notification.subject,
      content: notification.content,
      status: 'PENDING',
      retryCount: 3,
      lastError: 'SMTP no disponible',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await service.markFailed('event-1', 'SMTP no disponible');

    expect(repoMock.update).toHaveBeenCalledWith('notification-1', {
      status: 'FAILED',
      retryCount: 3,
      lastError: 'SMTP no disponible',
    });
  });

  it('no fabrica una dirección sintética en enviarUnificada cuando solo se informa destinatarioId sin email', async () => {
    useCaseMock.execute.mockResolvedValue({
      success: false,
      id: 'notification-failed-1',
      status: 'FAILED',
    });

    const result = await service.enviarUnificada({
      destinatarioId: 'usr-uuid-sin-email',
      rol: 'CLIENTE',
      canal: NotificationChannelDto.EMAIL,
      asunto: 'Aviso manual',
      mensaje: 'Sin correo registrado.',
    });

    expect(useCaseMock.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: NotificationChannelDto.EMAIL,
        recipient: 'usr-uuid-sin-email',
      }),
      undefined,
      false,
      false,
    );
    expect(useCaseMock.execute.mock.calls[0][0].recipient).not.toContain(
      '@notificaciones.m8.local',
    );
    expect(result.estado).toBe('FALLIDA');
    expect(result.status).toBe('FAILED');
    expect(result.success).toBe(false);
  });

  it('el reintento manual usa el email que la agenda conoció después de la falla', async () => {
    const contactDirectory = { findEmail: jest.fn().mockResolvedValue('cliente1@ejemplo.test') };
    service = new NotificationsService(useCaseMock, repoMock, contactDirectory as any);
    const log = {
      id: 'notification-2',
      eventId: 'evt-1',
      recipientUserId: 'c1e00000-0000-4000-8000-000000000001',
      channel: NotificationChannelDto.EMAIL,
      recipient: 'c1e00000-0000-4000-8000-000000000001',
      subject: 'El conductor llegó',
      content: 'Tu conductor llegó al punto de encuentro.',
      status: 'FAILED' as const,
      retryCount: 0,
      lastError:
        'No existe un medio de entrega disponible: el destinatario no informó una dirección de email válida.',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    repoMock.findMany.mockResolvedValueOnce([log]);

    await service.retry(log.id);

    expect(contactDirectory.findEmail).toHaveBeenCalledWith(log.recipientUserId);
    expect(useCaseMock.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: NotificationChannelDto.EMAIL,
        recipient: 'cliente1@ejemplo.test',
        recipientUserId: log.recipientUserId,
      }),
      'evt-1',
      true,
      false,
      true,
    );
  });

  it('el reintento manual no cambia a EMAIL una notificación que falló sólo por canal PUSH preferido', async () => {
    const contactDirectory = { findEmail: jest.fn().mockResolvedValue('cliente1@ejemplo.test') };
    service = new NotificationsService(useCaseMock, repoMock, contactDirectory as any);
    const log = {
      id: 'notification-3',
      eventId: 'evt-2',
      recipientUserId: 'usr-push',
      channel: NotificationChannelDto.PUSH,
      recipient: 'usr-push',
      subject: 'Aviso',
      content: 'Aviso',
      status: 'FAILED' as const,
      retryCount: 0,
      lastError: 'No hay un proveedor configurado para el canal PUSH.',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    repoMock.findMany.mockResolvedValueOnce([log]);

    await service.retry(log.id);

    expect(contactDirectory.findEmail).not.toHaveBeenCalled();
    expect(useCaseMock.execute).toHaveBeenCalledWith(
      expect.objectContaining({ channel: NotificationChannelDto.PUSH, recipient: 'usr-push' }),
      'evt-2',
      true,
      false,
      true,
    );
  });

  it('debe enmascarar correo y datos sensibles en los logs de NotificationsService (RNF-19)', async () => {
    const { Logger } = await import('@nestjs/common');
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();

    try {
      await service.send({
        channel: NotificationChannelDto.EMAIL,
        recipient: 'usuario.privado@correo.com',
        subject: 'Pago de ARS 4500.50 con DNI 42123456',
        content: 'Detalle',
      });

      await service.send({
        channel: NotificationChannelDto.EMAIL,
        recipient: 'fallo@correo.com',
        subject: 'Aviso',
        content: 'Aviso',
        failureReason: 'Sin correo para Calle Falsa 123 y ARS 900.00',
      });

      const allLogs = [
        ...logSpy.mock.calls.map((c) => String(c[0])),
        ...warnSpy.mock.calls.map((c) => String(c[0])),
      ].join(' | ');

      expect(allLogs).not.toContain('usuario.privado@correo.com');
      expect(allLogs).not.toContain('fallo@correo.com');
      expect(allLogs).not.toContain('4500.50');
      expect(allLogs).not.toContain('42123456');
      expect(allLogs).not.toContain('Calle Falsa 123');
      expect(allLogs).toContain('u***o@correo.com');
      expect(allLogs).toContain('[MONTO-ENMASCARADO]');
    } finally {
      logSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});
