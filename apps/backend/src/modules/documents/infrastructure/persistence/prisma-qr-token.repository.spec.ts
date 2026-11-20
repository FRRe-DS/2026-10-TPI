import { Logger } from '@nestjs/common';
import { PrismaService } from '../../../../common/prisma.service';
import { PrismaQrTokenRepository } from './prisma-qr-token.repository';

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
