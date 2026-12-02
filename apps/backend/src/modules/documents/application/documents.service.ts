import { Injectable, Inject, Logger } from '@nestjs/common';
import {
  GenerateQrDto,
  VerifyQrDto,
  ResendReceiptDto,
} from './dto/documents.dto';
import {
  ReceiptRecord,
  ReceiptRepositoryPort,
  RECEIPT_REPOSITORY_PORT,
} from '../domain/ports/receipt.repository.port';
import { GenerateQrUseCase } from './use-cases/generate-qr.use-case';
import { VerifyQrUseCase } from './use-cases/verify-qr.use-case';
import { ResendReceiptUseCase } from './use-cases/resend-receipt.use-case';
import {
  maskEmail,
  maskQrToken,
  maskSensitiveText,
} from '../../../common/privacy-masking.util';

/**
 * Servicio de aplicación para Documentos y QR (Módulo 8)
 *
 * Fachada de aplicación que delega sus operaciones a casos de uso hexagonales:
 * - GenerateQrUseCase (RF-8.3)
 * - VerifyQrUseCase (RF-8.3 / RF-6.4 / RNF-08)
 * - ResendReceiptUseCase (RF-8.5)
 */
@Injectable()
export class DocumentsService {
  private readonly logger = new Logger(DocumentsService.name);

  constructor(
    private readonly generateQrUseCase: GenerateQrUseCase,
    private readonly verifyQrUseCase: VerifyQrUseCase,
    @Inject(RECEIPT_REPOSITORY_PORT)
    private readonly receiptRepo: ReceiptRepositoryPort,
    private readonly resendReceiptUseCase: ResendReceiptUseCase,
  ) {}

  // ─── QR (RF-8.3 / RF-6.4) ───────────────────────────────────────────────────

  async generateQr(dto: GenerateQrDto) {
    const result = await this.generateQrUseCase.execute(dto);
    this.logger.log(
      `QR generado vía DocumentsService (tripId=${maskSensitiveText(dto.tripId)}, token=${maskQrToken(result.token)})`,
    );
    return result;
  }

  async verifyQr(dto: VerifyQrDto) {
    const result = await this.verifyQrUseCase.execute(dto);
    this.logger.log(
      `QR verificado vía DocumentsService (tripId=${maskSensitiveText(dto.tripId)}, token=${maskQrToken(dto.token)})`,
    );
    return result;
  }

  // ─── Comprobantes (RF-8.4) ──────────────────────────────────────────────────

  /**
   * Busca un comprobante existente por tripId.
   * Utilizado por el controlador para la descarga (el GET no crea registros).
   */
  async findReceiptByTripId(tripId: string): Promise<ReceiptRecord | null> {
    return this.receiptRepo.findByTripId(tripId);
  }

  /**
   * Busca un comprobante polimórficamente por comprobanteId (UUID), receiptCode o viajeId (tripId).
   */
  async findReceiptByIdOrTripId(idOrTripId: string): Promise<ReceiptRecord | null> {
    if (this.receiptRepo.findByIdOrTripId) {
      return this.receiptRepo.findByIdOrTripId(idOrTripId);
    }
    return this.receiptRepo.findByTripId(idOrTripId);
  }

  /**
   * Lista comprobantes aplicando filtros opcionales.
   */
  async findAllReceipts(filters?: {
    viajeId?: string;
    pagoId?: string;
    clienteId?: string;
  }): Promise<ReceiptRecord[]> {
    if (this.receiptRepo.findMany) {
      return this.receiptRepo.findMany(filters);
    }
    if (filters?.viajeId) {
      const found = await this.receiptRepo.findByTripId(filters.viajeId);
      return found ? [found] : [];
    }
    return [];
  }

  // ─── Reenvío (RF-8.5) ───────────────────────────────────────────────────────
  async resendReceipt(dto: ResendReceiptDto) {
    this.logger.log(
      `Solicitando reenvío de comprobante (tripId=${maskSensitiveText(dto.tripId)}, email=${maskEmail(dto.email)})`,
    );
    return this.resendReceiptUseCase.execute(dto);
  }
}
