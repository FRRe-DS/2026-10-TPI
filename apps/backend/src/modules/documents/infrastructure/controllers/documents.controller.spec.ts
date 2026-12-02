import { Test, TestingModule } from '@nestjs/testing';
import {
  NotFoundException,
  GoneException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from '../../application/documents.service';
import { QrReplacedException } from '../../domain/exceptions/qr-replaced.exception';
import { GenerateReceiptPdfUseCase } from '../../application/use-cases/generate-receipt-pdf.use-case';
import { RegisterReceiptUseCase } from '../../application/use-cases/register-receipt.use-case';
import { RegisterReceiptDto } from '../../application/dto/documents.dto';
import { ReceiptRecord } from '../../domain/ports/receipt.repository.port';
import * as crypto from 'crypto';
import { Response } from 'express';
import { RedisService } from '../../../../common/redis.service';
import { VerifyQrUseCase } from '../../application/use-cases/verify-qr.use-case';
import { QrTokenRecord, QrTokenRepositoryPort } from '../../domain/ports/qr-token.repository.port';

describe('DocumentsController (RF-8.3, RF-8.4, RF-8.5)', () => {
  let controller: DocumentsController;
  let documentsService: jest.Mocked<Partial<DocumentsService>>;
  let generatePdfUseCase: jest.Mocked<Partial<GenerateReceiptPdfUseCase>>;
  let registerReceiptUseCase: jest.Mocked<Partial<RegisterReceiptUseCase>>;

  const mockOriginalDate = new Date('2026-10-15T14:30:00.000Z');

  const mockReceiptRecord: ReceiptRecord = {
    id: 'receipt-uuid-123',
    receiptCode: 'REC-2026-00042',
    tripId: 'trip-abc-123',
    passengerId: 'usr-p-456',
    passengerEmail: 'pasajero@ejemplo.com',
    amount: 3500.5,
    currency: 'ARS',
    driverName: 'Juan Conductor',
    metadata: { route: 'Centro -> Norte' },
    issuedAt: mockOriginalDate,
  };

  const createMockResponse = () => {
    const res: Partial<Response> = {};
    res.set = jest.fn().mockReturnValue(res);
    res.end = jest.fn().mockReturnValue(res);
    return res as Response;
  };

  beforeEach(async () => {
    documentsService = {
      findReceiptByTripId: jest.fn(),
      generateQr: jest.fn().mockResolvedValue({
        token: 'qr_trip-1_abc',
        tripId: 'trip-1',
        qrDataUrl: 'data:image/png;base64,sample',
        expiresAt: new Date(Date.now() + 300000).toISOString(),
        ttlSeconds: 300,
      }),
      verifyQr: jest.fn().mockImplementation(async (dto) => {
        if (dto.token === 'not-found') throw new NotFoundException();
        if (dto.token === 'used') throw new GoneException('Ya utilizado');
        if (dto.token === 'expired') throw new GoneException('El código QR ha expirado');
        if (dto.token === 'wrong-trip') throw new BadRequestException('Viaje no coincide');
        return {
          valid: true,
          tripId: dto.tripId,
          token: dto.token,
          verifiedAt: new Date().toISOString(),
          message: 'Código QR verificado exitosamente. Inicio de viaje habilitado.',
        };
      }),
      resendReceipt: jest.fn(),
    };

    generatePdfUseCase = {
      execute: jest.fn().mockResolvedValue(new Uint8Array([37, 80, 68, 70])), // %PDF
    };

    registerReceiptUseCase = {
      execute: jest.fn().mockResolvedValue(mockReceiptRecord),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [DocumentsController],
      providers: [
        { provide: DocumentsService, useValue: documentsService },
        { provide: GenerateReceiptPdfUseCase, useValue: generatePdfUseCase },
        { provide: RegisterReceiptUseCase, useValue: registerReceiptUseCase },
      ],
    }).compile();

    controller = module.get<DocumentsController>(DocumentsController);
  });

  it('debe estar definido', () => {
    expect(controller).toBeDefined();
  });

  describe('QR Endpoints (RF-8.3)', () => {
    it('generateQr debe llamar al servicio y retornar el token y dataUrl', async () => {
      const dto = { tripId: 'trip-1', passengerId: 'usr-1', ttlSeconds: 300 };
      const result = await controller.generateQr(dto);

      expect(result).toBeDefined();
      expect(result.token).toBe('qr_trip-1_abc');
      expect(documentsService.generateQr).toHaveBeenCalledWith(dto);
    });

    it('verifyQr debe llamar al servicio y retornar confirmación exitosa', async () => {
      const dto = { token: 'qr_trip-1_abc', tripId: 'trip-1' };
      const result = await controller.verifyQr(dto);

      expect(result.valid).toBe(true);
      expect(documentsService.verifyQr).toHaveBeenCalledWith(dto);
    });

    it('verifyQr debe propagar 404 si el token no existe', async () => {
      await expect(controller.verifyQr({ token: 'not-found', tripId: 'trip-1' })).rejects.toThrow(
        NotFoundException,
      );
    });

    it('verifyQr debe propagar 410 si el token ya fue utilizado', async () => {
      await expect(controller.verifyQr({ token: 'used', tripId: 'trip-1' })).rejects.toThrow(
        GoneException,
      );
    });

    it('verifyQr debe propagar 400 si el viaje no coincide', async () => {
      await expect(controller.verifyQr({ token: 'wrong-trip', tripId: 'trip-2' })).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('POST /documents/receipts (registerReceipt - RF-8.4)', () => {
    const dto: RegisterReceiptDto = {
      tripId: 'trip-abc-123',
      passengerId: 'usr-p-456',
      passengerEmail: 'pasajero@ejemplo.com',
      amount: 3500.5,
      currency: 'ARS',
      driverName: 'Juan Conductor',
    };

    it('debe registrar el comprobante y responder con ReceiptResponseDto formateado', async () => {
      const response = await controller.registerReceipt(dto);

      expect(registerReceiptUseCase.execute).toHaveBeenCalledWith({
        tripId: 'trip-abc-123',
        passengerId: 'usr-p-456',
        passengerEmail: 'pasajero@ejemplo.com',
        amount: 3500.5,
        currency: 'ARS',
        driverName: 'Juan Conductor',
      });

      expect(response).toEqual({
        id: 'receipt-uuid-123',
        receiptCode: 'REC-2026-00042',
        tripId: 'trip-abc-123',
        passengerId: 'usr-p-456',
        passengerEmail: 'pasajero@ejemplo.com',
        amount: 3500.5,
        currency: 'ARS',
        driverName: 'Juan Conductor',
        issuedAt: mockOriginalDate.toISOString(),
      });
    });

    it('debe utilizar ARS por defecto si no se especifica currency', async () => {
      const dtoWithoutCurrency: RegisterReceiptDto = {
        ...dto,
        currency: undefined,
      };

      await controller.registerReceipt(dtoWithoutCurrency);

      expect(registerReceiptUseCase.execute).toHaveBeenCalledWith(
        expect.objectContaining({ currency: 'ARS' }),
      );
    });
  });

  describe('GET /documents/receipts/:tripId/download (downloadPdf - RF-8.4)', () => {
    it('debe regenerar y descargar el PDF cuando el comprobante existe, preservando la fecha de emisión original', async () => {
      (documentsService.findReceiptByTripId as jest.Mock).mockResolvedValue(mockReceiptRecord);
      const res = createMockResponse();

      await controller.downloadPdf('trip-abc-123', res);

      expect(documentsService.findReceiptByTripId).toHaveBeenCalledWith('trip-abc-123');
      expect(registerReceiptUseCase.execute).not.toHaveBeenCalled();

      expect(generatePdfUseCase.execute).toHaveBeenCalledWith({
        tripId: 'trip-abc-123',
        passengerEmail: 'pasajero@ejemplo.com',
        amount: 3500.5,
        currency: 'ARS',
        driverName: 'Juan Conductor',
        issuedAt: mockOriginalDate,
      });

      expect(res.set).toHaveBeenCalledWith({
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'attachment; filename="comprobante-REC-2026-00042.pdf"',
        'Content-Length': 4,
      });

      expect(res.end).toHaveBeenCalledWith(Buffer.from(new Uint8Array([37, 80, 68, 70])));
    });

    it('debe responder 404 (NotFoundException) si el comprobante no existe en base de datos', async () => {
      (documentsService.findReceiptByTripId as jest.Mock).mockResolvedValue(null);
      const res = createMockResponse();

      await expect(controller.downloadPdf('trip-inexistente', res)).rejects.toThrow(
        NotFoundException,
      );

      expect(generatePdfUseCase.execute).not.toHaveBeenCalled();
      expect(res.end).not.toHaveBeenCalled();
    });
  });

  describe('POST /documents/receipts/resend (resendReceipt - RF-8.5)', () => {
    const resendDto = {
      tripId: 'trip-abc-123',
      email: 'destino@ejemplo.com',
    };

    it('debe invocar a documentsService.resendReceipt y responder 200 con ResendReceiptResponseDto', async () => {
      const expectedResponse = {
        success: true,
        tripId: 'trip-abc-123',
        receiptCode: 'REC-2026-00042',
        sentTo: 'destino@ejemplo.com',
        timestamp: '2026-10-17T15:40:00.000Z',
      };
      (documentsService.resendReceipt as jest.Mock).mockResolvedValue(expectedResponse);

      const result = await controller.resendReceipt(resendDto);

      expect(documentsService.resendReceipt).toHaveBeenCalledWith(resendDto);
      expect(result).toEqual(expectedResponse);
    });

    it('debe propagar NotFoundException (404) si el viaje no existe', async () => {
      (documentsService.resendReceipt as jest.Mock).mockRejectedValue(
        new NotFoundException('No existe comprobante para este viaje'),
      );

      await expect(controller.resendReceipt(resendDto)).rejects.toThrow(NotFoundException);
    });
  });

  describe('Rutas Canónicas del Contrato Coordinado Definitivo (G10 + G7)', () => {
    it('POST /viajes/:viajeId/qr (generarQrViaje) debe retornar imagenPng y qrDataUrl', async () => {
      const result = await controller.generarQrViaje('trip-1', {
        clienteId: 'usr-1',
        validezSegundos: 300,
      });

      expect(result.viajeId).toBe('trip-1');
      expect(result.estado).toBe('VIGENTE');
      expect(result.imagenPng).toBe('sample');
      expect(result.qrDataUrl).toBe('data:image/png;base64,sample');
      expect(documentsService.generateQr).toHaveBeenCalledWith({
        tripId: 'trip-1',
        passengerId: 'usr-1',
        ttlSeconds: 300,
      });
    });

    describe('QR de un viaje ajeno (participantes conocidos por M8)', () => {
      const cliente = (sub: string) => ({
        authenticated: true as const,
        sub,
        rol: 'CLIENTE',
        roles: ['CLIENTE'],
      });
      const controllerWith = (relation: string) =>
        new DocumentsController(
          documentsService as any,
          generatePdfUseCase as any,
          registerReceiptUseCase as any,
          undefined,
          undefined,
          { relation: jest.fn().mockResolvedValue(relation) } as any,
        );

      it('403 si M8 sabe que el viaje es de otros usuarios', async () => {
        await expect(
          controllerWith('AJENO').generarQrViaje(
            'trip-ajeno',
            { clienteId: 'cli-intruso' },
            undefined,
            cliente('cli-intruso'),
          ),
        ).rejects.toThrow(ForbiddenException);
      });

      it('genera el QR si el cliente participa del viaje', async () => {
        const result = await controllerWith('PARTICIPA').generarQrViaje(
          'trip-propio',
          { clienteId: 'cli-1' },
          undefined,
          cliente('cli-1'),
        );
        expect(result.estado).toBe('VIGENTE');
      });

      it('genera el QR si M8 todavía no conoce el viaje (regla del contrato)', async () => {
        const result = await controllerWith('DESCONOCIDO').generarQrViaje(
          'trip-nuevo',
          { clienteId: 'cli-1' },
          undefined,
          cliente('cli-1'),
        );
        expect(result.estado).toBe('VIGENTE');
      });

      it('un SERVICIO puede generar el QR de cualquier viaje', async () => {
        const result = await controllerWith('AJENO').generarQrViaje(
          'trip-x',
          { clienteId: 'cli-1' },
          undefined,
          { authenticated: true as const, sub: 'grupo-12', rol: 'SERVICIO', roles: ['SERVICIO'] },
        );
        expect(result.estado).toBe('VIGENTE');
      });
    });

    it('POST /qr/validaciones (validarQrUnificado) debe validar el QR y mapear 409 si ya fue usado y 422 si expiró o no coincide el viaje', async () => {
      const result = await controller.validarQrUnificado(
        { token: 'qr_trip-1_abc', viajeId: 'trip-1' },
        'idem-val-ok-1',
      );

      expect(result.valido).toBe(true);
      expect(result.viajeId).toBe('trip-1');
      expect(result.usadoEn).toBeDefined();

      await expect(
        controller.validarQrUnificado({ token: 'used', viajeId: 'trip-1' }, 'idem-val-used-1'),
      ).rejects.toThrow(ConflictException);

      await expect(
        controller.validarQrUnificado({ token: 'expired', viajeId: 'trip-1' }, 'idem-val-exp-1'),
      ).rejects.toThrow(UnprocessableEntityException);

      await expect(
        controller.validarQrUnificado({ token: 'wrong-trip', viajeId: 'trip-2' }, 'idem-val-wrong-1'),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('POST /qr/validaciones acepta clave determinista de 72 caracteres de M6, exige Idempotency-Key (400), devuelve 200 idempotente y 422 si cambia el cuerpo', async () => {
      const viajeId = '550e8400-e29b-41d4-a716-446655440010';
      const qrToken = `qr_${viajeId}_abc123def456`;
      const m6Key = `qr-${viajeId}-${crypto.createHash('sha256').update(qrToken).digest('hex').slice(0, 32)}`;
      expect(m6Key).toHaveLength(72);

      // Sin Idempotency-Key -> 400 sin consumir el QR
      await expect(
        controller.validarQrUnificado({ token: qrToken, viajeId }, undefined),
      ).rejects.toThrow(BadRequestException);
      // Vacío o >255 -> 400
      await expect(
        controller.validarQrUnificado({ token: qrToken, viajeId }, ''),
      ).rejects.toThrow(BadRequestException);
      await expect(
        controller.validarQrUnificado({ token: qrToken, viajeId }, 'k'.repeat(256)),
      ).rejects.toThrow(BadRequestException);
      expect(documentsService.verifyQr).not.toHaveBeenCalled();

      // Primera validación con clave determinista -> 200
      (documentsService.verifyQr as jest.Mock).mockResolvedValueOnce({
        qrId: '11111111-2222-4333-8444-555555555555',
        valid: true,
        tripId: viajeId,
        token: qrToken,
        verifiedAt: '2026-12-01T10:00:00.000Z',
        message: 'Código QR verificado exitosamente.',
      });
      const first = await controller.validarQrUnificado({ token: qrToken, viajeId }, m6Key);
      expect(first).toMatchObject({
        qrId: '11111111-2222-4333-8444-555555555555',
        viajeId,
        usadoEn: '2026-12-01T10:00:00.000Z',
      });

      // Reintento con misma clave y mismo cuerpo -> misma respuesta sin volver a consumir
      const second = await controller.validarQrUnificado({ token: qrToken, viajeId }, m6Key);
      expect(second).toEqual(first);
      expect(documentsService.verifyQr).toHaveBeenCalledTimes(1);

      // Misma clave con distinto cuerpo -> 422
      await expect(
        controller.validarQrUnificado(
          { token: qrToken, viajeId: '99999999-e29b-41d4-a716-446655440099' },
          m6Key,
        ),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('POST /qr/validaciones garantiza consumo atómico bajo concurrencia (1 éxito y 1 conflicto 409) y persiste idempotencia tras reinicio con Redis', async () => {
      const viajeId = '550e8400-e29b-41d4-a716-446655440020';
      const qrId = '22222222-3333-4444-8555-666666666666';
      const qrToken = `qr_${viajeId}_atomic001`;

      // Simula PostgreSQL con UPDATE condicional atómico y Redis compartido entre reinicios
      const dbStore = new Map<string, QrTokenRecord>([
        [
          qrToken,
          {
            id: qrId,
            token: qrToken,
            tripId: viajeId,
            passengerId: 'usr-m6-1',
            isUsed: false,
            usedAt: null,
            expiresAt: new Date(Date.now() + 300_000),
            createdAt: new Date(),
          },
        ],
      ]);
      const redisStore = new Map<string, string>();
      const sharedRedis = {
        get: jest.fn(async (k: string) => redisStore.get(k) ?? null),
        set: jest.fn(async (k: string, v: string) => {
          redisStore.set(k, v);
        }),
        getDel: jest.fn(async (k: string) => {
          const v = redisStore.get(k) ?? null;
          redisStore.delete(k);
          return v;
        }),
        del: jest.fn(async (k: string) => {
          redisStore.delete(k);
        }),
      } as unknown as RedisService;

      const atomicRepo: QrTokenRepositoryPort = {
        save: jest.fn(),
        findByToken: jest.fn(async (t: string) => {
          const rec = dbStore.get(t);
          return rec ? { ...rec } : null;
        }),
        markAsUsed: jest.fn(async (t: string, usedAt?: Date) => {
          const rec = dbStore.get(t);
          if (!rec || rec.isUsed) return false;
          rec.isUsed = true;
          rec.usedAt = usedAt ?? new Date();
          return true;
        }),
      };

      const verifyQrUseCase = new VerifyQrUseCase(atomicRepo, sharedRedis);
      const realDocumentsService = {
        ...documentsService,
        verifyQr: (dto: { token: string; tripId: string }) => verifyQrUseCase.execute(dto),
      } as unknown as DocumentsService;

      const controllerBeforeRestart = new DocumentsController(
        realDocumentsService,
        generatePdfUseCase as unknown as GenerateReceiptPdfUseCase,
        registerReceiptUseCase as unknown as RegisterReceiptUseCase,
        sharedRedis,
      );

      const keyA = `qr-${viajeId}-${crypto.createHash('sha256').update(qrToken).digest('hex').slice(0, 32)}`;
      const keyB = `qr-${viajeId}-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb`;

      const settled = await Promise.allSettled([
        controllerBeforeRestart.validarQrUnificado({ token: qrToken, viajeId }, keyA),
        controllerBeforeRestart.validarQrUnificado({ token: qrToken, viajeId }, keyB),
      ]);

      const fulfilled = settled.filter((r): r is PromiseFulfilledResult<any> => r.status === 'fulfilled');
      const rejected = settled.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(ConflictException);
      expect(fulfilled[0].value).toMatchObject({ qrId, viajeId, usadoEn: expect.any(String) });

      // Simular reinicio del proceso: nueva instancia del controlador con memoria vacía pero mismo Redis
      const controllerAfterRestart = new DocumentsController(
        realDocumentsService,
        generatePdfUseCase as unknown as GenerateReceiptPdfUseCase,
        registerReceiptUseCase as unknown as RegisterReceiptUseCase,
        sharedRedis,
      );

      const winnerKey = settled[0].status === 'fulfilled' ? keyA : keyB;
      const replayedAfterRestart = await controllerAfterRestart.validarQrUnificado(
        { token: qrToken, viajeId },
        winnerKey,
      );
      expect(replayedAfterRestart).toEqual(fulfilled[0].value);

      // Misma clave tras reinicio con distinto cuerpo -> 422
      await expect(
        controllerAfterRestart.validarQrUnificado(
          { token: qrToken, viajeId: '00000000-0000-4000-8000-000000000099' },
          winnerKey,
        ),
      ).rejects.toThrow(UnprocessableEntityException);

      // QR ya consumido con una clave nueva tras reinicio -> 409
      await expect(
        controllerAfterRestart.validarQrUnificado({ token: qrToken, viajeId }, 'idem-new-after-restart'),
      ).rejects.toThrow(ConflictException);
    });

    it('POST /qr/validaciones debe rechazar con 409 REEMPLAZADO cuando el servicio lanza QrReplacedException', async () => {
      (documentsService.verifyQr as jest.Mock).mockRejectedValueOnce(new QrReplacedException());

      await expect(
        controller.validarQrUnificado(
          { token: 'qr_trip-replace_old', viajeId: 'trip-replace' },
          'idem-replaced-1',
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('POST /documents/qr/verify debe traducir QrReplacedException a ConflictException (409)', async () => {
      (documentsService.verifyQr as jest.Mock).mockRejectedValueOnce(new QrReplacedException());

      await expect(
        controller.verifyQr({
          token: 'qr_trip-replace_old',
          tripId: 'trip-replace',
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('GET /comprobantes/:comprobanteId/pdf (descargarComprobantePdf) debe resolver polimórficamente por UUID o viajeId', async () => {
      (documentsService.findReceiptByTripId as jest.Mock).mockResolvedValue(null);
      documentsService.findReceiptByIdOrTripId = jest
        .fn()
        .mockResolvedValue(mockReceiptRecord);
      const res = createMockResponse();

      await controller.descargarComprobantePdf('receipt-uuid-123', res);

      expect(documentsService.findReceiptByIdOrTripId).toHaveBeenCalledWith(
        'receipt-uuid-123',
      );
      expect(res.end).toHaveBeenCalled();
    });

    it('POST /comprobantes/:comprobanteId/reenvios envía siempre al email registrado del cliente y soporta Idempotency-Key', async () => {
      documentsService.findReceiptByIdOrTripId = jest
        .fn()
        .mockResolvedValue(mockReceiptRecord);
      (documentsService.resendReceipt as jest.Mock).mockResolvedValue({
        success: true,
        tripId: mockReceiptRecord.tripId,
        receiptCode: mockReceiptRecord.receiptCode,
        sentTo: mockReceiptRecord.passengerEmail,
        timestamp: '2026-11-27T12:00:00.000Z',
      });

      const first = await controller.reenviarComprobanteUnificado(
        'receipt-uuid-123',
        { canal: 'EMAIL' },
        'idem-reenvio-001',
      );
      const second = await controller.reenviarComprobanteUnificado(
        'receipt-uuid-123',
        { canal: 'EMAIL' },
        'idem-reenvio-001',
      );

      expect(documentsService.findReceiptByIdOrTripId).toHaveBeenCalledWith(
        'receipt-uuid-123',
      );
      expect(documentsService.resendReceipt).toHaveBeenCalledTimes(1);
      expect(documentsService.resendReceipt).toHaveBeenCalledWith({
        tripId: mockReceiptRecord.tripId,
        email: mockReceiptRecord.passengerEmail,
      });
      expect(first).toMatchObject({
        canal: 'EMAIL',
        estado: 'ENVIADA',
        comprobanteId: mockReceiptRecord.id,
        codigoComprobante: mockReceiptRecord.receiptCode,
        destinatario: mockReceiptRecord.passengerEmail,
      });
      expect(second).toEqual(first);
    });

    it('POST /comprobantes/:comprobanteId/reenvios rechaza canales distintos de EMAIL con 422 y otro propietario con 403', async () => {
      documentsService.findReceiptByIdOrTripId = jest
        .fn()
        .mockResolvedValue(mockReceiptRecord);

      await expect(
        controller.reenviarComprobanteUnificado('receipt-uuid-123', {
          canal: 'SMS',
        }),
      ).rejects.toThrow(UnprocessableEntityException);

      const otherClientIdentity = {
        authenticated: true as const,
        sub: 'otro-cliente',
        rol: 'CLIENTE',
        roles: ['CLIENTE'],
      };



      await expect(
        controller.reenviarComprobanteUnificado(
          'receipt-uuid-123',
          { canal: 'EMAIL' },
          undefined,
          otherClientIdentity,
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(documentsService.resendReceipt).not.toHaveBeenCalled();
    });
  });
});
