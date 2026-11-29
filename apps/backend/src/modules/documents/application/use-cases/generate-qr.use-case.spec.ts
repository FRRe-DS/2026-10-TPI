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
        createdAt: new Date(),
      } as QrTokenRecord)),
      findByToken: jest.fn(),
      markAsUsed: jest.fn(),
    };

    mockRedis = {
      set: jest.fn().mockResolvedValue(undefined),
      get: jest.fn(),
      getDel: jest.fn(),
      del: jest.fn(),
    } as any;

    useCase = new GenerateQrUseCase(mockRepo, mockRedis);
  });

  it('debe generar un QR con token válido y persistir en repo y Redis', async () => {
    const result = await useCase.execute({
      tripId: 'trip-abc',
      passengerId: 'pass-xyz',
      ttlSeconds: 120,
    });

    expect(result.tripId).toBe('trip-abc');
    expect(result.token).toMatch(/^qr_trip-abc_/);
    expect(result.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    expect(result.ttlSeconds).toBe(120);
    expect(recordQr).toHaveBeenCalledTimes(1);
    expect(recordQr).toHaveBeenCalledWith('generated');

    expect(mockRedis.set).toHaveBeenCalledWith(`qr:${result.token}`, expect.any(String), 120);
    expect(mockRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        tripId: 'trip-abc',
        passengerId: 'pass-xyz',
        isUsed: false,
      }),
    );
  });

  it.each(['cache', 'persistence', 'rendering'] as const)(
    'registra una sola finalización fallida en %s, sin datos de la solicitud',
    async (stage) => {
      const failure = new Error('private failure details');
      if (stage === 'cache') mockRedis.set.mockRejectedValueOnce(failure);
      if (stage === 'persistence') mockRepo.save.mockRejectedValueOnce(failure);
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
