import { BadRequestException, Inject } from '@nestjs/common';
import { isEmail } from 'class-validator';
import {
  ReceiptData,
  ReceiptRecord,
  ReceiptRepositoryPort,
  RECEIPT_REPOSITORY_PORT,
} from '../../domain/ports/receipt.repository.port';
import {
  isSyntheticEmail,
  isValidIsoCurrency,
  isValidReceiptAmount,
} from '../receipt-policy.util';

/**
 * Caso de uso: Registrar un comprobante de viaje (RF-8.4)
 *
 * Responsabilidad única: validar invariantes financieros y persistir los metadatos
 * del comprobante. Es idempotente: llamadas repetidas consistentes devuelven el
 * comprobante existente sin crear duplicados.
 */
export class RegisterReceiptUseCase {
  constructor(
    @Inject(RECEIPT_REPOSITORY_PORT)
    private readonly receiptRepo: ReceiptRepositoryPort,
  ) {}

  async execute(data: ReceiptData): Promise<ReceiptRecord> {
    if (!data.tripId?.trim() || !data.passengerId?.trim()) {
      throw new BadRequestException(
        'Los campos tripId y passengerId son obligatorios para registrar un comprobante.',
      );
    }

    if (!isValidReceiptAmount(data.amount)) {
      throw new BadRequestException(
        `El importe del comprobante (${String(data.amount)}) debe ser un número finito mayor o igual a 0.`,
      );
    }

    if (data.currency !== undefined && !isValidIsoCurrency(data.currency)) {
      throw new BadRequestException(
        `La moneda del comprobante (${String(data.currency)}) debe ser un código ISO 4217 válido (3 letras mayúsculas).`,
      );
    }

    if (data.passengerEmail) {
      const trimmedEmail = data.passengerEmail.trim();
      if (isSyntheticEmail(trimmedEmail) || !isEmail(trimmedEmail)) {
        throw new BadRequestException(
          'El email del pasajero no puede ser sintético ni tener formato inválido.',
        );
      }
    }

    return this.receiptRepo.save(data);
  }
}

