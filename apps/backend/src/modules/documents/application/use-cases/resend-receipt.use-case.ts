import {
  Injectable,
  Inject,
  NotFoundException,
  BadGatewayException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { isEmail } from 'class-validator';
import { isSyntheticEmail } from '../receipt-policy.util';
import {
  ReceiptRepositoryPort,
  RECEIPT_REPOSITORY_PORT,
} from '../../domain/ports/receipt.repository.port';
import { GenerateReceiptPdfUseCase } from './generate-receipt-pdf.use-case';
import { NotificationsService } from '../../../notifications/application/notifications.service';
import { NotificationChannelDto } from '../../../notifications/application/dto/send-notification.dto';
import {
  ResendReceiptDto,
  ResendReceiptResponseDto,
} from '../dto/documents.dto';
import { maskEmail } from '../../../../common/privacy-masking.util';

/**
 * Caso de uso: Reenviar comprobante de viaje por correo electrónico (RF-8.5)
 *
 * Flujo:
 * 1. Busca el comprobante persistido en base de datos.
 * 2. Lanza 404 (NotFoundException) si no existe, sin enviar correo.
 * 3. Regenera el PDF con los datos y la fecha original (issuedAt) guardada.
 * 4. Envía el correo adjuntando el PDF con nombre `comprobante-${receiptCode}.pdf`.
 * 5. No crea nuevos comprobantes ni muta su fecha.
 * 6. Lanza 502 (BadGatewayException) si falla el servicio de correo (no informa éxito falso).
 */
@Injectable()
export class ResendReceiptUseCase {
  private readonly logger = new Logger(ResendReceiptUseCase.name);

  constructor(
    @Inject(RECEIPT_REPOSITORY_PORT)
    private readonly receiptRepo: ReceiptRepositoryPort,
    private readonly generateReceiptPdfUseCase: GenerateReceiptPdfUseCase,
    private readonly notificationsService: NotificationsService,
  ) {}

  async execute(dto: ResendReceiptDto): Promise<ResendReceiptResponseDto> {
    if (
      !dto.email ||
      !isEmail(dto.email.trim()) ||
      isSyntheticEmail(dto.email)
    ) {
      throw new BadRequestException(
        'Se requiere una dirección de email real y válida para reenviar el comprobante.',
      );
    }

    // 1. Buscar comprobante persistido (por tripId o polimórficamente por comprobanteId/receiptCode)
    let receipt = await this.receiptRepo.findByTripId(dto.tripId);
    if (!receipt && this.receiptRepo.findByIdOrTripId) {
      receipt = await this.receiptRepo.findByIdOrTripId(dto.tripId);
    }

    // 2. Si no existe, responder 404 sin enviar correo
    if (!receipt) {
      this.logger.warn('Intento de reenvío para comprobante inexistente');
      throw new NotFoundException(
        `No existe comprobante registrado para el viaje "${dto.tripId}". ` +
        `Primero tiene que emitirse (pago informado por POST /eventos).`,
      );
    }

    // 3. Regenerar el PDF con los datos y fecha de emisión original
    const pdfBytes = await this.generateReceiptPdfUseCase.execute({
      tripId: receipt.tripId,
      passengerEmail: receipt.passengerEmail,
      ...(!receipt.passengerEmail && receipt.passengerId
        ? { passengerId: receipt.passengerId }
        : {}),
      amount: receipt.amount,
      currency: receipt.currency,
      driverName: receipt.driverName,
      issuedAt: receipt.issuedAt,
    });

    const attachmentFilename = `comprobante-${receipt.receiptCode}.pdf`;
    // Contrato de M8: el reenvío envía el enlace de descarga. Además se adjunta el PDF.
    // El enlace solo lleva el identificador opaco del comprobante (RNF-19) y exige sesión.
    const publicBaseUrl = (process.env.M8_PUBLIC_BASE_URL || 'http://localhost:3000').replace(
      /\/+$/,
      '',
    );
    const downloadUrl = `${publicBaseUrl}/api/v1/comprobantes/${encodeURIComponent(receipt.id)}/pdf`;
    const maskedEmail = maskEmail(dto.email);

    this.logger.log(
      `Reenviando comprobante ${receipt.receiptCode} a ${maskedEmail} con adjunto ${attachmentFilename}`,
    );

    // 4. Enviar PDF como adjunto oficial
    const sendResult = await this.notificationsService.send({
      channel: NotificationChannelDto.EMAIL,
      recipient: dto.email,
      subject: `Comprobante de Viaje #${receipt.receiptCode}`,
      content:
        `Estimado/a, adjuntamos su comprobante oficial correspondiente al viaje ` +
        `#${receipt.tripId} (${receipt.receiptCode}). ` +
        `Total abonado: ${receipt.currency} ${receipt.amount.toFixed(2)}. ` +
        `También puede descargarlo, iniciando sesión, desde: ${downloadUrl}`,
      referenceId: receipt.tripId,
      referenceType: 'TRIP',
      attachments: [
        {
          filename: attachmentFilename,
          content: Buffer.from(pdfBytes),
          contentType: 'application/pdf',
        },
      ],
    });

    // 6. No informar éxito si falla el envío de correo
    if (!sendResult.success) {
      this.logger.error(
        `Fallo al enviar correo a ${maskedEmail} para comprobante ${receipt.receiptCode}`,
      );
      throw new BadGatewayException(
        `No se pudo enviar el correo electrónico con el comprobante adjunto a "${maskedEmail}". ` +
        `Verifique el estado del servidor de correo.`,
      );
    }

    return {
      success: true,
      tripId: dto.tripId,
      receiptCode: receipt.receiptCode,
      sentTo: dto.email,
      timestamp: new Date().toISOString(),
    };
  }
}

