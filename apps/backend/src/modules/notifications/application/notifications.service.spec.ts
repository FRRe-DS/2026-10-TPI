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
});
