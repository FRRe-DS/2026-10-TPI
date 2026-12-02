import { Logger } from '@nestjs/common';
import { GenerateQrUseCase } from './generate-qr.use-case';
import { QrTokenRepositoryPort, QrTokenRecord } from '../../domain/ports/qr-token.repository.port';
import { RedisService } from '../../../../common/redis.service';

import { recordQr, reportTelemetry } from '../../../../observability/telemetry';

jest.mock('../../../../observability/telemetry', () => ({
  traceOperation: (_name: string, run: () => Promise<unknown>) => run(),
  recordQr: jest.fn(),
  reportTelemetry: jest.fn(),
}));

describe('GenerateQrUseCase (Unit Tests)', () => {
  let useCase: GenerateQrUseCase;
  let mockRepo: jest.Mocked<QrTokenRepositoryPort>;
  let mockRedis: jest.Mocked<RedisService>;

  beforeEach(() => {
    jest.clearAllMocks();
    mockRepo = {
      save: jest.fn().mockImplementation(async (data) => ({
        id: 'uuid-1',
        ...data,
        isUsed: false,
        usedAt: null,
        replacedAt: null,
        createdAt: new Date(),
      } as QrTokenRecord)),
      saveAndReplacePrevious: jest.fn().mockImplementation(async (data) => ({
        record: {
          id: 'uuid-1',
          ...data,
          isUsed: false,
          usedAt: null,
          replacedAt: null,
          createdAt: new Date(),
        } as QrTokenRecord,
        replacedTokens: [],
      })),
      findByToken: jest.fn(),
      markAsUsed: jest.fn(),
    };

    mockRedis = {
      set: jest.fn().mockResolvedValue(undefined),
      get: jest.fn().mockResolvedValue(null),
      getDel: jest.fn(),
      del: jest.fn(),
      compareAndDel: jest.fn(),
    } as any;

    useCase = new GenerateQrUseCase(mockRepo, mockRedis);
  });

  it('debe generar un QR con token opaco válido (sin tripId ni passengerId) y persistir en repo y Redis', async () => {
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    try {
      const result = await useCase.execute({
        tripId: 'trip-abc',
        passengerId: 'pass-xyz',
        ttlSeconds: 120,
      });

      expect(result.tripId).toBe('trip-abc');
      expect(result.token).toMatch(/^qr_[0-9a-f]{48}$/);
      expect(result.token).not.toContain('trip-abc');
      expect(result.token).not.toContain('pass-xyz');
      expect(result.qrDataUrl).toMatch(/^data:image\/png;base64,/);
      expect(result.ttlSeconds).toBe(120);
      expect(recordQr).toHaveBeenCalledTimes(1);
      expect(recordQr).toHaveBeenCalledWith('generated');

      expect(mockRedis.set).toHaveBeenCalledWith(`qr:${result.token}`, expect.any(String), 120);
      expect(mockRedis.set).toHaveBeenCalledWith('trip:trip-abc:active_token', result.token, 120);
      expect(mockRepo.saveAndReplacePrevious).toHaveBeenCalledWith(
        expect.objectContaining({
          tripId: 'trip-abc',
          passengerId: 'pass-xyz',
          isUsed: false,
        }),
      );
      expect(JSON.stringify(logSpy.mock.calls)).not.toContain(result.token);
      expect(JSON.stringify(logSpy.mock.calls)).not.toContain('trip-abc');
      expect(JSON.stringify(logSpy.mock.calls)).not.toContain('pass-xyz');
    } finally {
      logSpy.mockRestore();
    }
  });

  it('debe marcar el QR previo como REEMPLAZADO preservando su TTL remanente y sin resucitar expirados', async () => {
    const prevExpiresAt = new Date(Date.now() + 1800 * 1000);
    const expiredAt = new Date(Date.now() - 10_000);

    mockRepo.saveAndReplacePrevious!.mockResolvedValueOnce({
      record: {
        id: 'uuid-new',
        token: 'qr_trip-abc_new',
        tripId: 'trip-abc',
        passengerId: 'pass-xyz',
        isUsed: false,
        usedAt: null,
        replacedAt: null,
        expiresAt: new Date(Date.now() + 30 * 1000),
        createdAt: new Date(),
      },
      replacedTokens: [
        {
          id: 'uuid-prev',
          token: 'qr_trip-abc_prev',
          tripId: 'trip-abc',
          passengerId: 'pass-xyz',
          isUsed: false,
          usedAt: null,
          replacedAt: new Date(),
          expiresAt: prevExpiresAt,
          createdAt: new Date(),
        },
        {
          id: 'uuid-exp',
          token: 'qr_trip-abc_exp',
          tripId: 'trip-abc',
          passengerId: 'pass-xyz',
          isUsed: false,
          usedAt: null,
          replacedAt: new Date(),
          expiresAt: expiredAt,
          createdAt: new Date(),
        },
      ],
    });

    const result = await useCase.execute({
      tripId: 'trip-abc',
      passengerId: 'pass-xyz',
      ttlSeconds: 30,
    });

    const prevSetCall = mockRedis.set.mock.calls.find((c) => c[0] === 'qr:qr_trip-abc_prev');
    expect(prevSetCall).toBeDefined();
    expect(JSON.parse(prevSetCall![1])).toMatchObject({
      token: 'qr_trip-abc_prev',
      estado: 'REEMPLAZADO',
    });
    // Preserva TTL remanente (~1800s), no lo pisa con los 30s del nuevo token
    expect(prevSetCall![2]).toBeGreaterThan(1700);

    // No resucita tokens ya expirados en Redis
    expect(mockRedis.set.mock.calls.find((c) => c[0] === 'qr:qr_trip-abc_exp')).toBeUndefined();
    expect(mockRedis.set).toHaveBeenCalledWith('trip:trip-abc:active_token', result.token, 30);
  });

  it.each(['cache', 'persistence', 'rendering'] as const)(
    'registra una sola finalización fallida en %s, sin datos de la solicitud',
    async (stage) => {
      const failure = new Error('private failure details');
      if (stage === 'cache') mockRedis.set.mockRejectedValueOnce(failure);
      if (stage === 'persistence') mockRepo.saveAndReplacePrevious!.mockRejectedValueOnce(failure);
      const rendering = stage === 'rendering' ? jest.spyOn(require('qrcode'), 'toDataURL').mockRejectedValueOnce(failure) : undefined;
      try {
        await expect(useCase.execute({ tripId: 'trip-secret', passengerId: 'pass-secret' })).rejects.toBe(failure);
        expect(recordQr).toHaveBeenCalledTimes(1);
        expect(recordQr).toHaveBeenCalledWith('failed');
        expect(reportTelemetry).toHaveBeenCalledWith('ERROR', `qr.${stage}.failed`);
      } finally {
        rendering?.mockRestore();
      }
    },
  );
});
