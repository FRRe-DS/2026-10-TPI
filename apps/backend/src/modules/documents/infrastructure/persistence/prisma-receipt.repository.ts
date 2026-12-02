import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaClientKnownRequestError } from '@prisma/client/runtime/library';
import { PrismaService } from '../../../../common/prisma.service';
import {
  ReceiptData,
  ReceiptMotivo,
  ReceiptRecord,
  ReceiptRepositoryPort,
} from '../../domain/ports/receipt.repository.port';
import { maskSensitiveText } from '../../../../common/privacy-masking.util';
import * as crypto from 'crypto';

/**
 * Adaptador de persistencia: implementa ReceiptRepositoryPort con Prisma ORM
 * sobre la tabla DocumentReceipt de PostgreSQL/Supabase.
 *
 * Idempotencia y concurrencia:
 * 1. Dado que tripId no posee una restricción @unique en el schema actual,
 *    se utiliza una transacción interactiva con un advisory lock exclusivo de PostgreSQL
 *    (pg_advisory_xact_lock) basado en el hash del tripId.
 *    Esto garantiza que solicitudes simultáneas para el MISMO tripId se sincronicen
 *    atómica y transparentemente sin crear filas duplicadas.
 * 2. Si ocurre una colisión del constraint @unique en receiptCode (código P2002 de Prisma),
 *    el reintento se realiza por FUERA de la transacción (reintentando la transacción completa).
 *    Esto es indispensable en PostgreSQL porque una transacción abortada por un error
 *    no permite ejecutar más comandos hasta cerrarse y reabrirse limpiamente.
 */
@Injectable()
export class PrismaReceiptRepository implements ReceiptRepositoryPort {
  private readonly logger = new Logger(PrismaReceiptRepository.name);
  private readonly MAX_ATTEMPTS = 3;

  constructor(private readonly prisma: PrismaService) {}

  async save(data: ReceiptData): Promise<ReceiptRecord> {
    for (let attempt = 1; attempt <= this.MAX_ATTEMPTS; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          // Bloqueo consultivo atómico exclusivo para este tripId a nivel de transacción PostgreSQL.
          // Se libera automáticamente al finalizar la transacción (COMMIT o ROLLBACK).
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'trip_receipt_' + data.tripId}))`;

          const incomingMotivo: ReceiptMotivo =
            data.motivo ?? (data.paymentId ? 'PAGO' : 'FINALIZACION_VIAJE');
          const isRefund = incomingMotivo === 'REINTEGRO';
          const incomingCurrency = (data.currency ?? 'ARS').trim().toUpperCase();

          // 1. Si llega paymentId (M7), verificar primero si ya existe comprobante para ese pago/reintegro
          if (data.paymentId) {
            const existingByPayment = await tx.documentReceipt.findFirst({
              where: { paymentId: data.paymentId },
            });
            if (existingByPayment) {
              const existingRecord = this.toRecord(existingByPayment);
              this.assertFinancialConsistency(
                existingRecord,
                data,
                incomingCurrency,
                incomingMotivo,
              );
              this.logger.log(
                `Comprobante ya existe para paymentId=${maskSensitiveText(data.paymentId)} (${existingRecord.receiptCode}). Devolviendo existente.`,
              );
              return existingRecord;
            }
          }

          // 2. Verificar existencia para tripId distinguiendo comprobantes de cobro vs reintegro
          let existingForFamily: ReceiptRecord | null = null;
          if (isRefund) {
            if (typeof tx.documentReceipt.findMany === 'function') {
              const rowsForTrip = await tx.documentReceipt.findMany({
                where: { tripId: data.tripId },
              });
              const matchingRefund = rowsForTrip
                .map((row) => this.toRecord(row))
                .find((rec) => rec.motivo === 'REINTEGRO');
              existingForFamily = matchingRefund ?? null;
            }
          } else {
            const existingRow = await tx.documentReceipt.findFirst({
              where: { tripId: data.tripId },
            });
            if (existingRow) {
              const mapped = this.toRecord(existingRow);
              if (mapped.motivo !== 'REINTEGRO') {
                existingForFamily = mapped;
              } else if (typeof tx.documentReceipt.findMany === 'function') {
                const rowsForTrip = await tx.documentReceipt.findMany({
                  where: { tripId: data.tripId },
                });
                existingForFamily =
                  rowsForTrip
                    .map((row) => this.toRecord(row))
                    .find((rec) => rec.motivo !== 'REINTEGRO') ?? null;
              }
            }
          }

          if (existingForFamily) {
            this.assertFinancialConsistency(
              existingForFamily,
              data,
              incomingCurrency,
              incomingMotivo,
            );
            this.logger.log(
              `Comprobante ya existe para tripId=${maskSensitiveText(data.tripId)} (${existingForFamily.receiptCode}). Devolviendo existente.`,
            );
            return existingForFamily;
          }

          const receiptCode = this.generateReceiptCode();

          const created = await tx.documentReceipt.create({
            data: {
              receiptCode,
              tripId: data.tripId,
              ...(data.paymentId ? { paymentId: data.paymentId } : {}),
              passengerId: data.passengerId,
              amount: data.amount,
              currency: incomingCurrency,
              metadata: {
                passengerEmail: data.passengerEmail || null,
                driverName: data.driverName ?? null,
                motivo: incomingMotivo,
                ...(data.metadata ?? {}),
              },
            },
          });

          this.logger.log(
            `Comprobante creado exitosamente: ${created.receiptCode} para tripId=${maskSensitiveText(data.tripId)}`,
          );

          return this.toRecord(created);
        });
      } catch (error) {
        // En PostgreSQL, si create falla por P2002 la transacción queda en estado ABORTED.
        // Por eso el reintento se ubica aquí, por fuera del bloque $transaction,
        // reiniciando una transacción limpia desde cero.
        const isReceiptCodeCollision =
          error instanceof PrismaClientKnownRequestError &&
          error.code === 'P2002' &&
          this.isReceiptCodeTarget(error.meta);

        if (isReceiptCodeCollision && attempt < this.MAX_ATTEMPTS) {
          this.logger.warn(
            `Colisión de receiptCode en intento ${attempt}/${this.MAX_ATTEMPTS}. Reintentando transacción completa...`,
          );
          continue;
        }

        // Si se agotaron los intentos o fue un error diferente, relanzar
        throw error;
      }
    }

    throw new Error(
      `No se pudo generar un código único de comprobante tras ${this.MAX_ATTEMPTS} intentos.`,
    );
  }

  async findByTripId(tripId: string): Promise<ReceiptRecord | null> {
    const row = await this.prisma.documentReceipt.findFirst({
      where: { tripId },
    });
    return row ? this.toRecord(row) : null;
  }

  async findByIdOrTripId(idOrTripId: string): Promise<ReceiptRecord | null> {
    // Prioridad 1 (contrato oficial): coincidencia exacta por comprobanteId (UUID).
    const byId = await this.prisma.documentReceipt.findFirst({
      where: { id: idOrTripId },
    });
    if (byId) {
      return this.toRecord(byId);
    }

    // Prioridad 2 (compatibilidad): código de comprobante o identificador de viaje.
    const row = await this.prisma.documentReceipt.findFirst({
      where: {
        OR: [
          { receiptCode: idOrTripId },
          { tripId: idOrTripId },
        ],
      },
    });
    return row ? this.toRecord(row) : null;
  }

  async findMany(filters?: {
    viajeId?: string;
    pagoId?: string;
    clienteId?: string;
  }): Promise<ReceiptRecord[]> {
    const rows = await this.prisma.documentReceipt.findMany({
      where: {
        tripId: filters?.viajeId || undefined,
        paymentId: filters?.pagoId || undefined,
        passengerId: filters?.clienteId || undefined,
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return rows.map((row) => this.toRecord(row));
  }

  /**
   * Genera un código de comprobante con entropía criptográfica para evitar colisiones.
   * Formato: REC-YYYY-XXXXXX
   * Combina fragmento temporal base36 y 4 caracteres hexadecimales aleatorios.
   */
  private generateReceiptCode(): string {
    const year = new Date().getFullYear();
    const timePart = Date.now().toString(36).slice(-3).toUpperCase();
    const randPart = crypto.randomBytes(2).toString('hex').toUpperCase();
    return `REC-${year}-${timePart}${randPart}`;
  }

  /**
   * Valida si el error P2002 de Prisma corresponde específicamente a receiptCode
   */
  private isReceiptCodeTarget(meta: unknown): boolean {
    if (!meta || typeof meta !== 'object') return true;
    const target = (meta as Record<string, unknown>)['target'];
    if (Array.isArray(target)) {
      return target.some((field) => String(field).includes('receiptCode'));
    }
    if (typeof target === 'string') {
      return target.includes('receiptCode');
    }
    return true;
  }

  private assertFinancialConsistency(
    existing: ReceiptRecord,
    incoming: ReceiptData,
    incomingCurrency: string,
    incomingMotivo: ReceiptMotivo,
  ): void {
    const amountDiffers = Math.abs(existing.amount - incoming.amount) > 0.0001;
    const currencyDiffers =
      existing.currency.toUpperCase() !== incomingCurrency.toUpperCase();
    const passengerDiffers = existing.passengerId !== incoming.passengerId;
    const tripDiffers =
      Boolean(existing.tripId) && existing.tripId !== incoming.tripId;
    const familyDiffers =
      (existing.motivo === 'REINTEGRO') !== (incomingMotivo === 'REINTEGRO');

    if (
      amountDiffers ||
      currencyDiffers ||
      passengerDiffers ||
      tripDiffers ||
      familyDiffers
    ) {
      throw new ConflictException({
        type: '/errores/comprobante-conflicto-financiero',
        title: 'Conflicto financiero al registrar comprobante',
        detail: `Ya existe el comprobante ${existing.receiptCode} para el viaje ${existing.tripId} con datos financieros distintos (${existing.currency} ${existing.amount}, cliente ${existing.passengerId}); no se permite sobrescribirlo silenciosamente.`,
      });
    }
  }

  private toRecord(row: {
    id: string;
    receiptCode: string;
    tripId: string | null;
    paymentId?: string | null;
    passengerId: string;
    amount: { toString(): string };
    currency: string;
    metadata: unknown;
    createdAt: Date;
  }): ReceiptRecord {
    const raw = row.metadata;
    const meta: Record<string, unknown> =
      raw !== null && typeof raw === 'object' && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : {};
    const rawMotivo = meta['motivo'];
    const motivo: ReceiptMotivo =
      rawMotivo === 'FINALIZACION_VIAJE' ||
      rawMotivo === 'PAGO' ||
      rawMotivo === 'REINTEGRO'
        ? rawMotivo
        : row.paymentId
          ? 'PAGO'
          : 'FINALIZACION_VIAJE';

    return {
      id: row.id,
      receiptCode: row.receiptCode,
      tripId: row.tripId ?? '',
      ...(row.paymentId ? { paymentId: row.paymentId } : {}),
      passengerId: row.passengerId,
      passengerEmail:
        typeof meta['passengerEmail'] === 'string'
          ? meta['passengerEmail']
          : '',
      amount: parseFloat(row.amount.toString()),
      currency: row.currency,
      driverName: (meta['driverName'] as string | undefined) ?? undefined,
      motivo,
      metadata: meta,
      issuedAt: row.createdAt,
    };
  }
}
