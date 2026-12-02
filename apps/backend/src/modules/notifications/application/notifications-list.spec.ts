import { BadRequestException } from '@nestjs/common';
import { NotificationsService } from './notifications.service';
import { NotificationLogRecord } from '../domain/ports/notification-log.repository.port';

/**
 * GET /api/v1/notificaciones (RF-8.6): los filtros del contrato, incluido `tipoEvento`,
 * se aplican en la base junto con la paginación, y el total es el real (antes se
 * filtraba en memoria sobre las 50 más recientes).
 */
describe('NotificationsService.listarPaginadas', () => {
  const log = (overrides: Partial<NotificationLogRecord> = {}): NotificationLogRecord => ({
    id: 'n-1',
    eventId: 'evt-1',
    eventType: 'RESERVA_CREADA',
    recipientUserId: 'usr-1',
    channel: 'EMAIL',
    recipient: 'cliente@ejemplo.test',
    subject: 'Reserva registrada',
    content: 'Tu reserva fue registrada',
    status: 'SENT',
    retryCount: 0,
    lastError: null,
    referenceId: 'res-1',
    referenceType: 'RESERVATION',
    createdAt: new Date('2026-12-02T10:00:00Z'),
    updatedAt: new Date('2026-12-02T10:00:00Z'),
    ...overrides,
  });

  function serviceWith(findPage: jest.Mock) {
    const repo = {
      create: jest.fn(),
      update: jest.fn(),
      findByEventId: jest.fn(),
      findMany: jest.fn(),
      findPage,
    };
    return new NotificationsService({ execute: jest.fn() } as any, repo as any);
  }

  it('pasa todos los filtros a la base y devuelve el total real', async () => {
    const findPage = jest.fn().mockResolvedValue({ items: [log()], total: 137 });
    const service = serviceWith(findPage);

    const result = await service.listarPaginadas({
      recipient: 'usr-1',
      status: 'ENVIADA',
      canal: 'email',
      referenciaId: 'res-1',
      tipoEvento: 'reserva_creada',
      page: 2,
      size: 10,
    });

    expect(findPage).toHaveBeenCalledWith(
      {
        recipient: 'usr-1',
        status: 'SENT',
        channel: 'EMAIL',
        referenceId: 'res-1',
        eventType: 'RESERVA_CREADA',
      },
      2,
      10,
    );
    expect(result.totalElementos).toBe(137);
    expect(result.totalPaginas).toBe(14);
    expect(result.items[0]).toMatchObject({
      notificacionId: 'n-1',
      eventoId: 'evt-1',
      tipoEvento: 'RESERVA_CREADA',
    });
  });

  it('responde 400 ante un tipoEvento que no es del contrato', async () => {
    const findPage = jest.fn();
    const service = serviceWith(findPage);

    await expect(service.listarPaginadas({ tipoEvento: 'NO_EXISTE' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(findPage).not.toHaveBeenCalled();
  });

  it('responde 400 ante un estado inválido', async () => {
    const service = serviceWith(jest.fn());
    await expect(service.listarPaginadas({ status: 'CUALQUIERA' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('omite tipoEvento en la respuesta si la notificación no vino de un evento', async () => {
    const findPage = jest
      .fn()
      .mockResolvedValue({ items: [log({ eventId: null, eventType: null })], total: 1 });
    const result = await serviceWith(findPage).listarPaginadas({});
    expect(result.items[0]).not.toHaveProperty('tipoEvento');
  });
});
