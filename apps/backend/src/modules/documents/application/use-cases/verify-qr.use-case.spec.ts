import { Logger } from '@nestjs/common';
import { VerifyQrUseCase } from './verify-qr.use-case';
import { QrTokenRepositoryPort, QrTokenRecord } from '../../domain/ports/qr-token.repository.port';
import { QrReplacedException } from '../../domain/exceptions/qr-replaced.exception';
import { RedisService } from '../../../../common/redis.service';
import { BadRequestException, GoneException, NotFoundException } from '@nestjs/common';

describe('VerifyQrUseCase (Unit Tests)', () => {
  let useCase: VerifyQrUseCase;
  let mockRepo: jest.Mocked<QrTokenRepositoryPort>;
  let mockRedis: jest.Mocked<RedisService>;

  beforeEach(() => {
    mockRepo = {
      save: jest.fn(),
      saveAndReplacePrevious: jest.fn(),
      findByToken: jest.fn(),
      markAsUsed: jest.fn(),
    };

    mockRedis = {
      set: jest.fn(),
      get: jest.fn().mockResolvedValue(null),
      getDel: jest.fn().mockResolvedValue('value'),
      del: jest.fn().mockResolvedValue(undefined),
      compareAndDel: jest.fn().mockResolvedValue(true),
    } as any;

    useCase = new VerifyQrUseCase(mockRepo, mockRedis);
  });

  it('debe validar y consumir exitosamente un token válido sin exponer el token completo ni el tripId en logs', async () => {
    const token = 'qr_0123456789abcdef0123456789abcdef0123456789abcdef';
    const validRecord: QrTokenRecord = {
      id: 'uuid-1',
      token,
      tripId: 'trip-1',
      passengerId: 'pass-1',
      isUsed: false,
      usedAt: null,
      replacedAt: null,
      expiresAt: new Date(Date.now() + 60000),
      createdAt: new Date(),
    };

    mockRepo.findByToken.mockResolvedValue(validRecord);
    mockRepo.markAsUsed.mockResolvedValue(true);

    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    try {
      const result = await useCase.execute({
        token,
        tripId: 'trip-1',
      });

      expect(result.valid).toBe(true);
      expect(result.tripId).toBe('trip-1');
      expect(result.token).toBe(token);
      expect(mockRepo.markAsUsed).toHaveBeenCalledWith(token, expect.any(Date));
      expect(mockRedis.getDel).toHaveBeenCalledWith(`qr:${token}`);
      expect(mockRedis.compareAndDel).toHaveBeenCalledWith(
        'trip:trip-1:active_token',
        token,
      );

      const logged = JSON.stringify(logSpy.mock.calls);
      expect(logged).toContain('qr_***_cdef');
      expect(logged).not.toContain(token);
      expect(logged).not.toContain('trip-1');
    } finally {
      logSpy.mockRestore();
    }
  });

  it('debe lanzar QrReplacedException si el registro en PostgreSQL tiene replacedAt (incluso sin Redis)', async () => {
    const replacedRecord: QrTokenRecord = {
      id: 'uuid-rep',
      token: 'qr_trip-1_old',
      tripId: 'trip-1',
      passengerId: 'pass-1',
      isUsed: false,
      usedAt: null,
      replacedAt: new Date(),
      expiresAt: new Date(Date.now() + 60000),
      createdAt: new Date(),
    };

    mockRepo.findByToken.mockResolvedValue(replacedRecord);
    mockRedis.get.mockResolvedValue(null);

    await expect(
      useCase.execute({ token: 'qr_trip-1_old', tripId: 'trip-1' }),
    ).rejects.toThrow(QrReplacedException);
    expect(mockRepo.markAsUsed).not.toHaveBeenCalled();
  });

  it('debe lanzar QrReplacedException si Redis indica estado REEMPLAZADO o active_token distinto', async () => {
    const validRecord: QrTokenRecord = {
      id: 'uuid-1',
      token: 'qr_trip-1_old',
      tripId: 'trip-1',
      passengerId: 'pass-1',
      isUsed: false,
      usedAt: null,
      replacedAt: null,
      expiresAt: new Date(Date.now() + 60000),
      createdAt: new Date(),
    };

    mockRepo.findByToken.mockResolvedValue(validRecord);
    mockRedis.get.mockImplementation(async (key: string) => {
      if (key === 'trip:trip-1:active_token') return 'qr_trip-1_newer';
      return null;
    });

    await expect(
      useCase.execute({ token: 'qr_trip-1_old', tripId: 'trip-1' }),
    ).rejects.toThrow(QrReplacedException);
  });

  it('debe priorizar GoneException sobre QrReplacedException si el token ya fue usado', async () => {
    const usedAndReplaced: QrTokenRecord = {
      id: 'uuid-used',
      token: 'qr_trip-1_used',
      tripId: 'trip-1',
      passengerId: 'pass-1',
      isUsed: true,
      usedAt: new Date(),
      replacedAt: new Date(),
      expiresAt: new Date(Date.now() + 60000),
      createdAt: new Date(),
    };
    mockRepo.findByToken.mockResolvedValue(usedAndReplaced);

    await expect(
      useCase.execute({ token: 'qr_trip-1_used', tripId: 'trip-1' }),
    ).rejects.toThrow(GoneException);
  });

  it('debe lanzar QrReplacedException si pierde una carrera TOCTOU contra un reemplazo concurrente', async () => {
    const initialRecord: QrTokenRecord = {
      id: 'uuid-race',
      token: 'qr_trip-1_race',
      tripId: 'trip-1',
      passengerId: 'pass-1',
      isUsed: false,
      usedAt: null,
      replacedAt: null,
      expiresAt: new Date(Date.now() + 60000),
      createdAt: new Date(),
    };
    mockRepo.findByToken
      .mockResolvedValueOnce(initialRecord)
      .mockResolvedValueOnce({ ...initialRecord, replacedAt: new Date() });
    mockRepo.markAsUsed.mockResolvedValue(false);

    await expect(
      useCase.execute({ token: 'qr_trip-1_race', tripId: 'trip-1' }),
    ).rejects.toThrow(QrReplacedException);
  });

  it('debe lanzar GoneException si markAsUsed retorna false (competencia por consumo atómico - RNF-08)', async () => {
    const validRecord: QrTokenRecord = {
      id: 'uuid-1',
      token: 'qr_trip-race_token',
      tripId: 'trip-race',
      passengerId: 'pass-1',
      isUsed: false,
      usedAt: null,
      expiresAt: new Date(Date.now() + 60000),
      createdAt: new Date(),
    };

    mockRepo.findByToken.mockResolvedValue(validRecord);
    // Simula que otra solicitud concurrente ya consumió el registro
    mockRepo.markAsUsed.mockResolvedValue(false);

    await expect(
      useCase.execute({
        token: 'qr_trip-race_token',
        tripId: 'trip-race',
      }),
    ).rejects.toThrow(GoneException);
  });

  it('debe lanzar NotFoundException si el token no existe', async () => {
    mockRepo.findByToken.mockResolvedValue(null);
    mockRedis.get.mockResolvedValue(null);

    await expect(
      useCase.execute({
        token: 'qr_non_existent',
        tripId: 'trip-1',
      }),
    ).rejects.toThrow(NotFoundException);
  });

  it('debe lanzar BadRequestException si el tripId no coincide', async () => {
    const record: QrTokenRecord = {
      id: 'uuid-1',
      token: 'qr_trip-1_token',
      tripId: 'trip-1',
      passengerId: 'pass-1',
      isUsed: false,
      usedAt: null,
      expiresAt: new Date(Date.now() + 60000),
      createdAt: new Date(),
    };

    mockRepo.findByToken.mockResolvedValue(record);

    await expect(
      useCase.execute({
        token: 'qr_trip-1_token',
        tripId: 'trip-different',
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
