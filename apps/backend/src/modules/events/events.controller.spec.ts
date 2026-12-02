import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, UnprocessableEntityException } from '@nestjs/common';
import { EventsController, EventoEntradaDto } from './events.controller';
import { NotificationsService } from '../notifications/application/notifications.service';
import { IssueReceiptUseCase } from '../documents/application/use-cases/issue-receipt.use-case';
import { ContactDirectoryService } from '../notifications/application/contact-directory.service';

describe('EventsController (POST /api/v1/eventos - RF-8.1, RF-8.2, RF-8.4, RF-8.8)', () => {
  let controller: EventsController;
  let notificationsService: { send: jest.Mock };
  let issueReceiptUseCase: { execute: jest.Mock };

  const samplePdfBuffer = Buffer.from('%PDF-1.3\ncontenido\n%%EOF\n', 'latin1');

  beforeEach(async () => {
    notificationsService = {
      send: jest.fn().mockResolvedValue({
        success: true,
        id: 'notif-uuid-1',
        status: 'SENT',
      }),
    };

    issueReceiptUseCase = {
      execute: jest.fn().mockResolvedValue({
        receipt: {
          id: 'rec-uuid-1',
          receiptCode: 'REC-2026-00001',
          tripId: 'trip-uuid-1001',
          passengerId: 'usr-uuid-3003',
          passengerEmail: 'pasajero@ejemplo.com',
          amount: 4500,
          currency: 'ARS',
          issuedAt: new Date('2026-10-27T15:30:00.000Z'),
        },
        pdf: samplePdfBuffer,
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [EventsController],
      providers: [
        { provide: NotificationsService, useValue: notificationsService },
        { provide: IssueReceiptUseCase, useValue: issueReceiptUseCase },
      ],
    }).compile();

    controller = module.get<EventsController>(EventsController);
  });

  const buildValidEvent = (overrides: Partial<EventoEntradaDto> = {}): EventoEntradaDto => ({
    eventoId: '550e8400-e29b-41d4-a716-446655440000',
    tipo: 'VIAJE_FINALIZADO',
    origen: 'M6',
    ocurridoEn: '2026-10-27T15:30:00.000Z',
    viajeId: 'trip-uuid-1001',
    destinatarios: [
      {
        usuarioId: 'usr-uuid-3003',
        rol: 'CLIENTE',
        email: 'pasajero@ejemplo.com',
        canalesPreferidos: ['EMAIL'],
      },
    ],
    detalle: {
      origen: 'Centro',
      destino: 'Campus UTN',
      importe: { monto: 4500, moneda: 'ARS' },
    },
    ...overrides,
  });

  it('debe procesar VIAJE_FINALIZADO, generar automáticamente el PDF del comprobante, adjuntarlo al correo y responder 202', async () => {
    const dto = buildValidEvent();
    const res = await controller.recibirEvento(dto);

    expect(res).toEqual({
      eventoId: dto.eventoId,
      recibidoEn: expect.any(String),
    });

    expect(issueReceiptUseCase.execute).toHaveBeenCalledWith({
      tripId: 'trip-uuid-1001',
      passengerId: 'usr-uuid-3003',
      passengerEmail: 'pasajero@ejemplo.com',
      amount: 4500,
      currency: 'ARS',
    });

    expect(notificationsService.send).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'EMAIL',
        recipient: 'pasajero@ejemplo.com',
        referenceId: 'trip-uuid-1001',
        referenceType: 'TRIP',
        attachments: [
          {
            filename: 'comprobante-REC-2026-00001.pdf',
            content: samplePdfBuffer,
            contentType: 'application/pdf',
          },
        ],
      }),
      dto.eventoId,
    );
  });

  it('genera el PDF automáticamente aun cuando el canal preferido del pasajero no sea EMAIL', async () => {
    const dto = buildValidEvent({
      destinatarios: [
        {
          usuarioId: 'usr-uuid-3003',
          rol: 'CLIENTE',
          telefono: '+5493624000000',
          canalesPreferidos: ['SMS'],
        },
      ],
    });

    await controller.recibirEvento(dto);

    expect(issueReceiptUseCase.execute).toHaveBeenCalledTimes(1);
    expect(notificationsService.send).toHaveBeenCalledWith(
      expect.not.objectContaining({ attachments: expect.anything() }),
      dto.eventoId,
    );
  });

  it('debe garantizar idempotencia devolviendo la respuesta original si se repite el mismo eventoId con idéntico cuerpo (RNF-09)', async () => {
    const dto = buildValidEvent();
    const first = await controller.recibirEvento(dto);
    const second = await controller.recibirEvento(dto);

    expect(second).toEqual(first);
    expect(issueReceiptUseCase.execute).toHaveBeenCalledTimes(1);
    expect(notificationsService.send).toHaveBeenCalledTimes(1);
  });

  it('debe rechazar con 422 (UnprocessableEntityException) si el mismo eventoId llega con cuerpo diferente', async () => {
    const dto = buildValidEvent();
    await controller.recibirEvento(dto);

    const altered = buildValidEvent({ viajeId: 'trip-otro-999' });
    await expect(controller.recibirEvento(altered)).rejects.toThrow(
      UnprocessableEntityException,
    );
  });

  it('debe rechazar con 400 (BadRequestException) si no se incluye viajeId, reservaId ni pagoId', async () => {
    const invalid = buildValidEvent({
      viajeId: undefined,
      reservaId: undefined,
      pagoId: undefined,
    });

    await expect(controller.recibirEvento(invalid)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('cuando llegan VIAJE_FINALIZADO y PAGO_CAPTURADO del mismo viaje no duplica comprobantes, no reenvía el PDF dos veces ni repite un mismo hito terminal', async () => {
    const finDto = buildValidEvent({
      eventoId: 'evt-fin-1',
      tipo: 'VIAJE_FINALIZADO',
      origen: 'M6',
      viajeId: 'trip-combo-1',
    });
    const finDuplicadoConOtroEventoId = buildValidEvent({
      eventoId: 'evt-fin-duplicado-2',
      tipo: 'VIAJE_FINALIZADO',
      origen: 'M6',
      viajeId: 'trip-combo-1',
    });
    const pagoDto = buildValidEvent({
      eventoId: 'evt-pago-1',
      tipo: 'PAGO_CAPTURADO',
      origen: 'M7',
      viajeId: 'trip-combo-1',
      pagoId: 'pay-combo-1',
    });

    await controller.recibirEvento(finDto);
    await controller.recibirEvento(finDuplicadoConOtroEventoId);
    await controller.recibirEvento(pagoDto);

    // El VIAJE_FINALIZADO duplicado con otro eventoId se filtra como hito terminal ya procesado.
    expect(notificationsService.send).toHaveBeenCalledTimes(2);
    // Primer aviso (VIAJE_FINALIZADO): incluye el adjunto PDF.
    expect(notificationsService.send.mock.calls[0][0].attachments).toHaveLength(1);
    // Segundo aviso (PAGO_CAPTURADO): aviso distinto de pago, sin volver a adjuntar el PDF ya entregado.
    expect(notificationsService.send.mock.calls[1][0].subject).toBe('Confirmación de pago recibido');
    expect(notificationsService.send.mock.calls[1][0].attachments).toBeUndefined();
  });

  it('si VIAJE_FINALIZADO no trae importe no inventa monto falso y PAGO_CAPTURADO emite el comprobante con el monto real', async () => {
    await controller.recibirEvento(
      buildValidEvent({
        eventoId: 'evt-sin-importe',
        tipo: 'VIAJE_FINALIZADO',
        origen: 'M6',
        viajeId: 'trip-m7-amount',
        detalle: { origen: 'Centro', destino: 'UTN' },
      }),
    );

    expect(issueReceiptUseCase.execute).not.toHaveBeenCalled();
    expect(notificationsService.send).toHaveBeenCalledTimes(1);

    await controller.recibirEvento(
      buildValidEvent({
        eventoId: 'evt-con-importe-m7',
        tipo: 'PAGO_CAPTURADO',
        origen: 'M7',
        viajeId: 'trip-m7-amount',
        pagoId: 'pay-m7-amount',
        detalle: { importe: { monto: 6200, moneda: 'ARS' } },
      }),
    );

    expect(issueReceiptUseCase.execute).toHaveBeenCalledTimes(1);
    expect(issueReceiptUseCase.execute).toHaveBeenCalledWith(
      expect.objectContaining({ tripId: 'trip-m7-amount', amount: 6200, currency: 'ARS' }),
    );
    expect(notificationsService.send.mock.calls[1][0].attachments).toHaveLength(1);
  });

  it('si PDFKit falla en VIAJE_FINALIZADO el evento queda procesado y PAGO_CAPTURADO recupera el adjunto PDF', async () => {
    issueReceiptUseCase.execute
      .mockResolvedValueOnce({
        receipt: {
          id: 'rec-uuid-1',
          receiptCode: 'REC-2026-00001',
          tripId: 'trip-recover-1',
          passengerId: 'usr-uuid-3003',
          passengerEmail: 'pasajero@ejemplo.com',
          amount: 4500,
          currency: 'ARS',
          issuedAt: new Date('2026-10-27T15:30:00.000Z'),
        },
        pdf: null,
        pdfError: 'Error transitorio en PDFKit',
      })
      .mockResolvedValueOnce({
        receipt: {
          id: 'rec-uuid-1',
          receiptCode: 'REC-2026-00001',
          tripId: 'trip-recover-1',
          passengerId: 'usr-uuid-3003',
          passengerEmail: 'pasajero@ejemplo.com',
          amount: 4500,
          currency: 'ARS',
          issuedAt: new Date('2026-10-27T15:30:00.000Z'),
        },
        pdf: samplePdfBuffer,
      });

    const finDto = buildValidEvent({
      eventoId: 'evt-pdf-fail-1',
      tipo: 'VIAJE_FINALIZADO',
      viajeId: 'trip-recover-1',
    });
    const firstRes = await controller.recibirEvento(finDto);
    const repeatRes = await controller.recibirEvento(finDto);

    // Queda marcado como procesado: repetir el evento no vuelve a disparar avisos.
    expect(repeatRes).toEqual(firstRes);
    expect(notificationsService.send).toHaveBeenCalledTimes(1);
    expect(notificationsService.send.mock.calls[0][0].attachments).toBeUndefined();

    // Al llegar PAGO_CAPTURADO con PDFKit operativo, se adjunta el PDF recuperado.
    await controller.recibirEvento(
      buildValidEvent({
        eventoId: 'evt-pago-recover-2',
        tipo: 'PAGO_CAPTURADO',
        origen: 'M7',
        viajeId: 'trip-recover-1',
        pagoId: 'pay-recover-1',
      }),
    );
    expect(notificationsService.send).toHaveBeenCalledTimes(2);
    expect(notificationsService.send.mock.calls[1][0].attachments).toHaveLength(1);
  });

  it('acepta EventoEntrada sin email ni teléfono sin inventar direcciones sintéticas y no marca el hito terminal como exitoso si fallan las entregas', async () => {
    notificationsService.send.mockResolvedValue({
      success: false,
      id: 'notif-failed-no-contact',
      status: 'FAILED',
      retryable: false,
    });

    const dtoSinContacto = buildValidEvent({
      eventoId: 'evt-m6-sin-contacto',
      tipo: 'VIAJE_FINALIZADO',
      origen: 'M6',
      viajeId: 'trip-sin-contacto-1',
      destinatarios: [
        { usuarioId: 'usr-cliente-m6', rol: 'CLIENTE' },
        { usuarioId: 'usr-conductor-m6', rol: 'CONDUCTOR' },
      ],
    });

    const res = await controller.recibirEvento(dtoSinContacto);
    expect(res).toEqual({
      eventoId: 'evt-m6-sin-contacto',
      recibidoEn: expect.any(String),
    });

    expect(issueReceiptUseCase.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        passengerId: 'usr-cliente-m6',
        passengerEmail: '',
      }),
    );
    expect(issueReceiptUseCase.execute.mock.calls[0][0].passengerEmail).not.toContain(
      '@notificaciones.m8.local',
    );

    expect(notificationsService.send).toHaveBeenCalledTimes(2);
    for (const [sentDto] of notificationsService.send.mock.calls) {
      expect(sentDto.recipient).not.toContain('@notificaciones.m8.local');
      expect(sentDto.attachments).toBeUndefined();
      expect(sentDto.failureReason).toContain('No existe un medio de entrega disponible');
    }

    // Como las entregas fallaron, el hito terminal no quedó bloqueado para un nuevo evento corregido con email real
    notificationsService.send.mockResolvedValue({
      success: true,
      id: 'notif-sent-ok',
      status: 'SENT',
    });
    const dtoCorregido = buildValidEvent({
      eventoId: 'evt-m6-con-contacto',
      tipo: 'VIAJE_FINALIZADO',
      origen: 'M6',
      viajeId: 'trip-sin-contacto-1',
      destinatarios: [
        { usuarioId: 'usr-cliente-m6', rol: 'CLIENTE', email: 'real@ejemplo.com' },
      ],
    });

    await controller.recibirEvento(dtoCorregido);
    expect(notificationsService.send).toHaveBeenCalledTimes(3);
    expect(notificationsService.send.mock.calls[2][0]).toEqual(
      expect.objectContaining({
        channel: 'EMAIL',
        recipient: 'real@ejemplo.com',
      }),
    );
  });

  it('registra la limitación de PUSH sin proveedor cuando canalesPreferidos es únicamente PUSH', async () => {
    notificationsService.send.mockResolvedValue({
      success: false,
      id: 'notif-push-failed',
      status: 'FAILED',
      retryable: false,
    });

    const dtoPush = buildValidEvent({
      eventoId: 'evt-m6-push-only',
      tipo: 'VIAJE_INICIADO',
      origen: 'M6',
      viajeId: 'trip-push-1',
      destinatarios: [
        {
          usuarioId: 'usr-push-99',
          rol: 'CLIENTE',
          canalesPreferidos: ['PUSH'],
        },
      ],
    });

    await controller.recibirEvento(dtoPush);

    expect(notificationsService.send).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'PUSH',
        recipient: 'usr-push-99',
        failureReason: 'No hay un proveedor configurado para el canal PUSH.',
      }),
      'evt-m6-push-only',
    );
  });

  it('usa EMAIL real como respaldo cuando canalesPreferidos es [PUSH, EMAIL] y se informa email válido', async () => {
    const dtoFallback = buildValidEvent({
      eventoId: 'evt-m6-push-email-fallback',
      tipo: 'VIAJE_INICIADO',
      origen: 'M6',
      viajeId: 'trip-fallback-1',
      destinatarios: [
        {
          usuarioId: 'usr-fallback-1',
          rol: 'CLIENTE',
          email: 'fallback@ejemplo.com',
          canalesPreferidos: ['PUSH', 'EMAIL'],
        },
      ],
    });

    await controller.recibirEvento(dtoFallback);

    expect(notificationsService.send).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'EMAIL',
        recipient: 'fallback@ejemplo.com',
      }),
      'evt-m6-push-email-fallback',
    );
    expect(notificationsService.send.mock.calls[0][0].failureReason).toBeUndefined();
  });

  it('conserva el eventoId UUID original sin sufijos de índice al despachar múltiples destinatarios y es insensible al orden', async () => {
    const eventoId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const dtoOrdenA = buildValidEvent({
      eventoId,
      tipo: 'VIAJE_INICIADO',
      origen: 'M6',
      viajeId: 'trip-uuid-multi',
      destinatarios: [
        { usuarioId: 'usr-cliente-1', rol: 'CLIENTE', email: 'cliente@ejemplo.com' },
        { usuarioId: 'usr-conductor-1', rol: 'CONDUCTOR', email: 'conductor@ejemplo.com' },
      ],
    });
    const dtoOrdenB = buildValidEvent({
      ...dtoOrdenA,
      destinatarios: [...dtoOrdenA.destinatarios].reverse(),
    });

    const first = await controller.recibirEvento(dtoOrdenA);
    const second = await controller.recibirEvento(dtoOrdenB);

    expect(second).toEqual(first);
    expect(notificationsService.send).toHaveBeenCalledTimes(2);
    expect(notificationsService.send).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        recipientUserId: 'usr-cliente-1',
        recipient: 'cliente@ejemplo.com',
      }),
      eventoId,
    );
    expect(notificationsService.send).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        recipientUserId: 'usr-conductor-1',
        recipient: 'conductor@ejemplo.com',
      }),
      eventoId,
    );
  });

  describe('Agenda de contactos de M8 (M6/M7 informan solo usuarioId y rol)', () => {
    const CLIENTE_ID = 'c1e00000-0000-4000-8000-000000000001';
    let agendaController: EventsController;

    beforeEach(async () => {
      const contacts = new Map<string, any>();
      const repo = {
        upsert: jest.fn(async (c: any) => {
          contacts.set(c.userId, { ...(contacts.get(c.userId) ?? {}), ...c });
        }),
        findByUserId: jest.fn(async (id: string) => contacts.get(id) ?? null),
      };
      const module: TestingModule = await Test.createTestingModule({
        controllers: [EventsController],
        providers: [
          { provide: NotificationsService, useValue: notificationsService },
          { provide: IssueReceiptUseCase, useValue: issueReceiptUseCase },
          { provide: ContactDirectoryService, useValue: new ContactDirectoryService(repo as any) },
        ],
      }).compile();
      agendaController = module.get<EventsController>(EventsController);
    });

    it('usa el email que M5 informó en VIAJE_SOLICITADO para un aviso posterior de M6 sin email', async () => {
      await agendaController.recibirEvento({
        eventoId: '11111111-1111-4111-8111-111111111111',
        tipo: 'VIAJE_SOLICITADO',
        origen: 'M5',
        ocurridoEn: '2026-12-03T10:00:00.000Z',
        viajeId: '22222222-2222-4222-8222-222222222222',
        destinatarios: [{ usuarioId: CLIENTE_ID, rol: 'CLIENTE', email: 'cliente1@ejemplo.test' }],
      } as EventoEntradaDto);

      notificationsService.send.mockClear();
      const arribo = {
        eventoId: '33333333-3333-4333-8333-333333333333',
        tipo: 'VIAJE_ARRIBO_CONDUCTOR',
        origen: 'M6',
        ocurridoEn: '2026-12-03T10:05:00.000Z',
        viajeId: '22222222-2222-4222-8222-222222222222',
        destinatarios: [{ usuarioId: CLIENTE_ID, rol: 'CLIENTE' }],
      } as EventoEntradaDto;
      await agendaController.recibirEvento(arribo);

      expect(notificationsService.send).toHaveBeenCalledWith(
        expect.objectContaining({
          channel: 'EMAIL',
          recipient: 'cliente1@ejemplo.test',
          recipientUserId: CLIENTE_ID,
        }),
        arribo.eventoId,
      );
      expect(notificationsService.send.mock.calls[0][0].failureReason).toBeUndefined();

      // Repetir el mismo evento (mismo cuerpo, sin email) sigue siendo idempotente: no hay 422
      notificationsService.send.mockClear();
      await expect(
        agendaController.recibirEvento({
          ...arribo,
          destinatarios: [{ usuarioId: CLIENTE_ID, rol: 'CLIENTE' }],
        } as EventoEntradaDto),
      ).resolves.toMatchObject({ eventoId: arribo.eventoId });
      expect(notificationsService.send).not.toHaveBeenCalled();
    });

    it('sin contacto conocido el aviso queda FALLIDA con el motivo del contrato', async () => {
      await agendaController.recibirEvento({
        eventoId: '44444444-4444-4444-8444-444444444444',
        tipo: 'VIAJE_ARRIBO_CONDUCTOR',
        origen: 'M6',
        ocurridoEn: '2026-12-03T10:05:00.000Z',
        viajeId: '55555555-5555-4555-8555-555555555555',
        destinatarios: [{ usuarioId: 'desconocido-1', rol: 'CLIENTE' }],
      } as EventoEntradaDto);

      expect(notificationsService.send).toHaveBeenCalledWith(
        expect.objectContaining({
          recipient: 'desconocido-1',
          failureReason: expect.stringContaining('no informó'),
        }),
        '44444444-4444-4444-8444-444444444444',
      );
    });
  });
});
