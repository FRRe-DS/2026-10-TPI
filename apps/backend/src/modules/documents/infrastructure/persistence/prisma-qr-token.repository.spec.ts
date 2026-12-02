import { Logger } from '@nestjs/common';
import { PrismaQrTokenRepository } from './prisma-qr-token.repository';
import { PrismaService } from '../../../../common/prisma.service';

describe('PrismaQrTokenRepository (Unit Tests con Mock)', () => {
  let repository: PrismaQrTokenRepository;
  let mockPrisma: any;

  beforeEach(() => {
    mockPrisma = {
      qrVerificationToken: {
        create: jest.fn(),
        findUnique: jest.fn(),
        findMany: jest.fn(),
        updateMany: jest.fn(),
      },
      $transaction: jest.fn(),
    };

    repository = new PrismaQrTokenRepository(mockPrisma as unknown as PrismaService);
  });

  it('debe estar definido', () => {
    expect(repository).toBeDefined();
  });

  describe('save', () => {
    it('debe persistir el token en Prisma y retornar el registro', async () => {
      const now = new Date();
      mockPrisma.qrVerificationToken.create.mockResolvedValue({
        id: 'uuid-1',
        token: 'qr_trip-1_abc',
        tripId: 'trip-1',
        passengerId: 'pass-1',
        isUsed: false,
        usedAt: null,
        expiresAt: now,
        createdAt: now,
      });

      const result = await repository.save({
        token: 'qr_trip-1_abc',
        tripId: 'trip-1',
        passengerId: 'pass-1',
        expiresAt: now,
      });

      expect(result.token).toBe('qr_trip-1_abc');
      expect(mockPrisma.qrVerificationToken.create).toHaveBeenCalledWith({
        data: {
          token: 'qr_trip-1_abc',
          tripId: 'trip-1',
          passengerId: 'pass-1',
          expiresAt: now,
          isUsed: false,
        },
      });
    });

    it('debe usar fallback en memoria si Prisma lanza una excepción', async () => {
      mockPrisma.qrVerificationToken.create.mockRejectedValue(new Error('DB unreachable'));
      const now = new Date();

      const result = await repository.save({
        token: 'qr_fallback_token',
        tripId: 'trip-fallback',
        passengerId: 'pass-fb',
        expiresAt: now,
      });

      expect(result).toBeDefined();
      expect(result.token).toBe('qr_fallback_token');

      // Debe poder recuperarse vía findByToken desde la memoria de respaldo
      mockPrisma.qrVerificationToken.findUnique.mockRejectedValue(new Error('DB unreachable'));
      const found = await repository.findByToken('qr_fallback_token');
      expect(found).toBeDefined();
      expect(found?.tripId).toBe('trip-fallback');
    });
  });

  describe('findByToken', () => {
    it('debe retornar el token si existe en Prisma', async () => {
      const now = new Date();
      mockPrisma.qrVerificationToken.findUnique.mockResolvedValue({
        id: 'uuid-1',
        token: 'qr_token_found',
        tripId: 'trip-found',
        passengerId: 'pass-1',
        isUsed: false,
        usedAt: null,
        expiresAt: now,
        createdAt: now,
      });

      const result = await repository.findByToken('qr_token_found');
      expect(result).toBeDefined();
      expect(result?.token).toBe('qr_token_found');
    });

    it('debe retornar null si no existe', async () => {
      mockPrisma.qrVerificationToken.findUnique.mockResolvedValue(null);
      const result = await repository.findByToken('non-existent');
      expect(result).toBeNull();
    });
  });

  describe('markAsUsed', () => {
    it('debe retornar true si updateMany actualizó una fila (count = 1)', async () => {
      mockPrisma.qrVerificationToken.updateMany.mockResolvedValue({ count: 1 });

      const success = await repository.markAsUsed('qr_token_atomic');
      expect(success).toBe(true);
      expect(mockPrisma.qrVerificationToken.updateMany).toHaveBeenCalledWith({
        where: {
          token: 'qr_token_atomic',
          isUsed: false,
          replacedAt: null,
        },
        data: {
          isUsed: true,
          usedAt: expect.any(Date),
        },
      });
    });

    it('debe retornar false si updateMany no actualizó filas (count = 0, ya consumido previamente)', async () => {
      mockPrisma.qrVerificationToken.updateMany.mockResolvedValue({ count: 0 });

      const success = await repository.markAsUsed('qr_token_already_used');
      expect(success).toBe(false);
    });
  });

  describe('saveAndReplacePrevious', () => {
    it('debe adquirir advisory lock, marcar previos como reemplazados y guardar el nuevo en una transacción', async () => {
      const now = new Date();
      const prevRow = {
        id: 'uuid-old',
        token: 'qr_trip-1_old',
        tripId: 'trip-1',
        passengerId: 'pass-1',
        isUsed: false,
        usedAt: null,
        replacedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
        createdAt: now,
      };
      const newRow = {
        id: 'uuid-new',
        token: 'qr_trip-1_new',
        tripId: 'trip-1',
        passengerId: 'pass-1',
        isUsed: false,
        usedAt: null,
        replacedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
        createdAt: now,
      };

      const tx = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        qrVerificationToken: {
          findMany: jest.fn().mockResolvedValue([prevRow]),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          create: jest.fn().mockResolvedValue(newRow),
        },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(tx));

      const result = await repository.saveAndReplacePrevious({
        token: 'qr_trip-1_new',
        tripId: 'trip-1',
        passengerId: 'pass-1',
        expiresAt: newRow.expiresAt,
      });

      expect(tx.$executeRaw).toHaveBeenCalled();
      expect(tx.qrVerificationToken.updateMany).toHaveBeenCalledWith({
        where: {
          id: { in: ['uuid-old'] },
          isUsed: false,
          replacedAt: null,
        },
        data: { replacedAt: expect.any(Date) },
      });
      expect(result.record.token).toBe('qr_trip-1_new');
      expect(result.replacedTokens).toHaveLength(1);
      expect(result.replacedTokens[0].token).toBe('qr_trip-1_old');
      expect(result.replacedTokens[0].replacedAt).toBeInstanceOf(Date);
    });

    it('debe usar fallback en memoria si la transacción falla y rechazar markAsUsed en el reemplazado', async () => {
      mockPrisma.$transaction.mockRejectedValue(new Error('DB unreachable'));

      await repository.saveAndReplacePrevious({
        token: 'qr_mem_old',
        tripId: 'trip-mem',
        passengerId: 'pass-1',
        expiresAt: new Date(Date.now() + 60_000),
      });

      const second = await repository.saveAndReplacePrevious({
        token: 'qr_mem_new',
        tripId: 'trip-mem',
        passengerId: 'pass-1',
        expiresAt: new Date(Date.now() + 60_000),
      });

      expect(second.replacedTokens.map((r) => r.token)).toContain('qr_mem_old');

      mockPrisma.qrVerificationToken.updateMany.mockRejectedValue(new Error('DB unreachable'));
      await expect(repository.markAsUsed('qr_mem_old')).resolves.toBe(false);
    });
  });
});

it('mantiene el respaldo de QR sin copiar datos de las excepciones Prisma a los logs', async () => {
  const token = 'private-test-token';
  const error = new Error(`Prisma rejected ${token}`);
  const fail = () => Promise.reject(error);
  const prisma = {
    qrVerificationToken: { create: fail, findUnique: fail, updateMany: fail },
  } as unknown as PrismaService;
  const repository = new PrismaQrTokenRepository(prisma);
  const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  try {
    await expect(repository.save({ token, tripId: 'trip', passengerId: 'passenger', expiresAt: new Date() }))
      .resolves.toMatchObject({ token });
    await expect(repository.findByToken(token)).resolves.toMatchObject({ token });
    await expect(repository.markAsUsed(token)).resolves.toBe(true);
    expect(warn).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(token);
  } finally {
    warn.mockRestore();
  }
});
