import { Injectable, Logger } from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../../../../common/prisma.service';
import { reportTelemetry } from '../../../../observability/telemetry';
import {
  QrTokenData,
  QrTokenRecord,
  QrTokenRepositoryPort,
  SaveAndReplaceQrResult,
} from '../../domain/ports/qr-token.repository.port';

/**
 * Adaptador de persistencia: implementa QrTokenRepositoryPort utilizando Prisma ORM
 * sobre la tabla QrVerificationToken de PostgreSQL/Supabase.
 *
 * Concurrencia y atomicidad (RNF-08):
 * markAsUsed ejecuta un UPDATE condicional (UPDATE ... WHERE token = $1 AND is_used = false).
 * En PostgreSQL este mecanismo adquiere un bloqueo exclusivo de fila a nivel de motor,
 * garantizando que ante dos peticiones simultáneas solo una afecte filas (count = 1)
 * y la segunda retorne 0 filas afectadas (count = 0), impidiendo el doble consumo.
 */
@Injectable()
export class PrismaQrTokenRepository implements QrTokenRepositoryPort {
  private readonly logger = new Logger(PrismaQrTokenRepository.name);
  private readonly memoryFallback = new Map<string, QrTokenRecord>();

  constructor(private readonly prisma: PrismaService) {}

  async save(data: QrTokenData): Promise<QrTokenRecord> {
    try {
      const created = await this.prisma.qrVerificationToken.create({
        data: {
          token: data.token,
          tripId: data.tripId,
          passengerId: data.passengerId,
          expiresAt: data.expiresAt,
          isUsed: data.isUsed ?? false,
        },
      });
      const record = this.toRecord(created);
      this.memoryFallback.set(data.token, record);
      return record;
    } catch {
      reportTelemetry('WARN', 'qr.persistence.fallback');
      this.logger.warn('No se pudo persistir QrVerificationToken. Usando memoria de respaldo.');
      const record: QrTokenRecord = {
        id: crypto.randomUUID(),
        token: data.token,
        tripId: data.tripId,
        passengerId: data.passengerId,
        isUsed: data.isUsed ?? false,
        usedAt: null,
        replacedAt: null,
        expiresAt: data.expiresAt,
        createdAt: new Date(),
      };
      this.memoryFallback.set(data.token, record);
      return record;
    }
  }

  async saveAndReplacePrevious(data: QrTokenData): Promise<SaveAndReplaceQrResult> {
    const now = new Date();
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${data.tripId}))`;

        const activeRows = await tx.qrVerificationToken.findMany({
          where: {
            tripId: data.tripId,
            isUsed: false,
            replacedAt: null,
          },
        });

        if (activeRows.length > 0) {
          await tx.qrVerificationToken.updateMany({
            where: {
              id: { in: activeRows.map((row) => row.id) },
              isUsed: false,
              replacedAt: null,
            },
            data: { replacedAt: now },
          });
        }

        const created = await tx.qrVerificationToken.create({
          data: {
            token: data.token,
            tripId: data.tripId,
            passengerId: data.passengerId,
            expiresAt: data.expiresAt,
            isUsed: data.isUsed ?? false,
          },
        });

        return {
          record: this.toRecord(created),
          replacedTokens: activeRows.map((row) =>
            this.toRecord({ ...row, replacedAt: now }),
          ),
        };
      });

      for (const replaced of result.replacedTokens) {
        const mem = this.memoryFallback.get(replaced.token);
        if (mem) {
          mem.replacedAt = now;
        }
      }
      this.memoryFallback.set(data.token, result.record);
      return result;
    } catch {
      reportTelemetry('WARN', 'qr.persistence.fallback');
      this.logger.warn('No se pudo persistir QrVerificationToken. Usando memoria de respaldo.');

      const replacedTokens: QrTokenRecord[] = [];
      for (const mem of this.memoryFallback.values()) {
        if (mem.tripId === data.tripId && !mem.isUsed && !mem.replacedAt) {
          mem.replacedAt = now;
          replacedTokens.push({ ...mem });
        }
      }

      const record: QrTokenRecord = {
        id: 'mem-' + Date.now(),
        token: data.token,
        tripId: data.tripId,
        passengerId: data.passengerId,
        isUsed: data.isUsed ?? false,
        usedAt: null,
        replacedAt: null,
        expiresAt: data.expiresAt,
        createdAt: now,
      };
      this.memoryFallback.set(data.token, record);
      return { record, replacedTokens };
    }
  }

  async findByToken(token: string): Promise<QrTokenRecord | null> {
    try {
      const row = await this.prisma.qrVerificationToken.findUnique({
        where: { token },
      });
      if (row) {
        return this.toRecord(row);
      }
    } catch {
      this.logger.warn('Error consultando QrVerificationToken. Consultando memoria de respaldo.');
    }
    return this.memoryFallback.get(token) ?? null;
  }

  async markAsUsed(token: string, usedAt?: Date): Promise<boolean> {
    const timestamp = usedAt ?? new Date();
    try {
      const result = await this.prisma.qrVerificationToken.updateMany({
        where: {
          token,
          isUsed: false,
          replacedAt: null,
        },
        data: {
          isUsed: true,
          usedAt: timestamp,
        },
      });

      if (result.count > 0) {
        if (this.memoryFallback.has(token)) {
          const mem = this.memoryFallback.get(token)!;
          mem.isUsed = true;
          mem.usedAt = timestamp;
        }
        return true;
      }
      return false;
    } catch {
      this.logger.warn('Error actualizando QrVerificationToken. Usando memoria de respaldo.');
      const mem = this.memoryFallback.get(token);
      if (mem && !mem.isUsed && !mem.replacedAt) {
        mem.isUsed = true;
        mem.usedAt = timestamp;
        return true;
      }
      return false;
    }
  }

  private toRecord(row: {
    id: string;
    token: string;
    tripId: string;
    passengerId: string;
    isUsed: boolean;
    usedAt: Date | null;
    replacedAt?: Date | null;
    expiresAt: Date;
    createdAt: Date;
  }): QrTokenRecord {
    return {
      id: row.id,
      token: row.token,
      tripId: row.tripId,
      passengerId: row.passengerId,
      isUsed: row.isUsed,
      usedAt: row.usedAt,
      replacedAt: row.replacedAt ?? null,
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
    };
  }
}
