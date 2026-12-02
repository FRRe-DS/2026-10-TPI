import { Injectable, Logger } from '@nestjs/common';
import { isEmail } from 'class-validator';
import {
  recordNotification,
  reportTelemetry,
  traceOperation,
} from '../../../../observability/telemetry';
import { SendNotificationDto } from '../dto/send-notification.dto';
import {
  NotificationLogRecord,
  NotificationLogRepositoryPort,
} from '../../domain/ports/notification-log.repository.port';
import { NotificationSenderPort } from '../../domain/ports/notification-sender.port';
import { maskSensitiveText } from '../../../../common/privacy-masking.util';

export type SendNotificationCommand = SendNotificationDto & {
  recipientUserId?: string;
  failureReason?: string;
  /** TipoEvento del contrato que originó el aviso (uso interno, no llega por API). */
  eventType?: string;
};

@Injectable()
export class SendNotificationUseCase {
  private readonly logger = new Logger(SendNotificationUseCase.name);
  private readonly maxRetries = 3;
  private readonly inFlight = new Map<string, Promise<any>>();

  constructor(
    private readonly sender: NotificationSenderPort,
    private readonly notificationLogRepository: NotificationLogRepositoryPort,
  ) {}

  async execute(
    dto: SendNotificationCommand,
    eventId?: string,
    retryPending = false,
    deferRetriesToQueue = false,
    manualRetry = false,
  ) {
    return traceOperation(
      manualRetry ? 'notification.manual_retry' : 'notification.send',
      () => this.send(dto, eventId, retryPending, deferRetriesToQueue, manualRetry),
    );
  }

  private async send(
    dto: SendNotificationCommand,
    eventId: string | undefined,
    retryPending: boolean,
    deferRetriesToQueue: boolean,
    manualRetry: boolean,
  ) {
    const deliveryRecipientUserId = eventId
      ? dto.recipientUserId?.trim() || dto.recipient.trim()
      : dto.recipientUserId?.trim() || null;

    if (eventId && deliveryRecipientUserId) {
      const inFlightKey = `${eventId}::${deliveryRecipientUserId}`;
      const active = this.inFlight.get(inFlightKey);
      if (active) {
        try {
          const inFlightResult = await active;
          if (
            inFlightResult?.success ||
            (inFlightResult?.status === 'FAILED' && !inFlightResult?.retryable)
          ) {
            return {
              ...inFlightResult,
              duplicate: true,
            };
          }
        } catch {
          // Si la promesa en vuelo falló, permitimos continuar con el intento actual
        }
      }

      const executionPromise = this.performExecute(
        dto,
        eventId,
        deliveryRecipientUserId,
        retryPending,
        deferRetriesToQueue,
        manualRetry,
      );
      this.inFlight.set(inFlightKey, executionPromise);
      try {
        return await executionPromise;
      } finally {
        this.inFlight.delete(inFlightKey);
      }
    }

    return this.performExecute(
      dto,
      eventId,
      deliveryRecipientUserId,
      retryPending,
      deferRetriesToQueue,
      manualRetry,
    );
  }

  private async findExistingDelivery(
    eventId: string,
    recipientUserId: string,
    contactRecipient?: string,
  ): Promise<NotificationLogRecord | null> {
    if (this.notificationLogRepository.findByEventAndRecipient) {
      const exact =
        await this.notificationLogRepository.findByEventAndRecipient(
          eventId,
          recipientUserId,
        );
      if (exact) {
        return exact;
      }
      // Compatibilidad con registros históricos pre-migración cuyo recipientUserId fue backfilled con recipient (email)
      if (contactRecipient && contactRecipient !== recipientUserId) {
        return this.notificationLogRepository.findByEventAndRecipient(
          eventId,
          contactRecipient,
        );
      }
      return null;
    }
    const legacy = await this.notificationLogRepository.findByEventId(eventId);
    if (
      legacy &&
      legacy.recipientUserId &&
      legacy.recipientUserId !== recipientUserId &&
      legacy.recipientUserId !== contactRecipient
    ) {
      return null;
    }
    return legacy;
  }

  private async performExecute(
    dto: SendNotificationCommand,
    eventId?: string,
    deliveryRecipientUserId: string | null = null,
    retryPending = false,
    deferRetriesToQueue = false,
    manualRetry = false,
  ) {
    let existingLog: NotificationLogRecord | null = null;
    const allowRetryFailed = retryPending && !deferRetriesToQueue;
    if (eventId && deliveryRecipientUserId) {
      existingLog = await this.findExistingDelivery(
        eventId,
        deliveryRecipientUserId,
        dto.recipient.trim(),
      );
      if (existingLog) {
        if (existingLog.status === 'SENT') {
          reportTelemetry('INFO', 'notification.duplicate.sent');
          return {
            success: true,
            id: existingLog.id,
            status: 'SENT' as const,
            duplicate: true,
            retryable: false,
          };
        }
        if (existingLog.status === 'PENDING' && !retryPending) {
          reportTelemetry('WARN', 'notification.duplicate.pending');
          return {
            success: false,
            id: existingLog.id,
            status: 'PENDING' as const,
            duplicate: true,
            retryable: true,
          };
        }
        if (existingLog.status === 'FAILED' && !allowRetryFailed) {
          return {
            success: false,
            id: existingLog.id,
            status: 'FAILED' as const,
            duplicate: true,
            retryable: false,
          };
        }
      }
    }

    let status: 'SENT' | 'PENDING' | 'FAILED' = 'SENT';
    let errorMessage: string | null = null;
    let retryCount = 0;
    let retryable = false;
    const maxRetries = deferRetriesToQueue ? 0 : this.maxRetries;

    if (dto.failureReason) {
      status = 'FAILED';
      errorMessage = dto.failureReason;
      retryable = false;
      this.logger.warn(maskSensitiveText(errorMessage));
    } else if (dto.channel === 'EMAIL') {
      if (!isEmail(dto.recipient)) {
        status = 'FAILED';
        errorMessage =
          'No existe un medio de entrega disponible: el destinatario no informó una dirección de email válida.';
        retryable = false;
        this.logger.warn(maskSensitiveText(errorMessage));
      } else {
        for (let attempt = 0; attempt <= maxRetries; attempt++) {
          try {
            await traceOperation('notification.smtp.send', () =>
              this.sender.send({
                channel: dto.channel as any,
                recipient: dto.recipient,
                subject: dto.subject,
                content: dto.content,
                ...(dto.attachments ? { attachments: dto.attachments } : {}),
                ...(eventId
                  ? {
                      messageId: `<${eventId}.${encodeURIComponent(deliveryRecipientUserId ?? dto.recipient)}@movilidadurbana.local>`,
                    }
                  : {}),
              }),
            );
            status = 'SENT';
            errorMessage = null;
            retryable = false;
            break;
          } catch (error) {
            errorMessage = error instanceof Error ? error.message : String(error);
            status = deferRetriesToQueue ? 'PENDING' : 'FAILED';
            retryable = true;
            if (attempt < maxRetries) {
              retryCount++;
              reportTelemetry('WARN', 'notification.smtp.retrying');
            }
          }
        }
      }
    } else {
      status = 'FAILED';
      errorMessage = `No hay un proveedor configurado para el canal ${dto.channel}.`;
      retryable = false;
      this.logger.warn(maskSensitiveText(errorMessage));
    }

    const previouslyFailed = existingLog?.status === 'FAILED';
    let log: Pick<NotificationLogRecord, 'id'>;
    try {
      log = existingLog
        ? await this.notificationLogRepository.update(existingLog.id, {
            status,
            retryCount: existingLog.retryCount + retryCount + 1,
            lastError: errorMessage,
            // Un reintento puede usar un contacto que M8 conoció después (agenda de contactos)
            ...(existingLog.recipient !== dto.recipient ||
            existingLog.channel !== (dto.channel as any)
              ? { channel: dto.channel as any, recipient: dto.recipient }
              : {}),
          })
        : await this.notificationLogRepository.create({
            eventId: eventId || null,
            ...(deliveryRecipientUserId
              ? { recipientUserId: deliveryRecipientUserId }
              : {}),
            channel: dto.channel as any,
            recipient: dto.recipient,
            subject: dto.subject,
            content: dto.content,
            status,
            retryCount,
            lastError: errorMessage,
            referenceId: dto.referenceId,
            referenceType: dto.referenceType,
            ...(dto.eventType ? { eventType: dto.eventType } : {}),
          });
    } catch (error: any) {
      // Manejo de condición de carrera si dos procesos intentan insertar el mismo (eventId, recipientUserId) en PostgreSQL (P2002)
      if (
        eventId &&
        deliveryRecipientUserId &&
        (error?.code === 'P2002' || String(error?.message).includes('unique'))
      ) {
        const fresh = await this.findExistingDelivery(
          eventId,
          deliveryRecipientUserId,
          dto.recipient.trim(),
        );
        if (fresh) {
          return {
            success: fresh.status === 'SENT',
            id: fresh.id,
            status: fresh.status,
            duplicate: true,
            retryable: fresh.status === 'PENDING',
          };
        }
      }
      reportTelemetry('ERROR', 'notification.persistence.failed');
      throw error;
    }

    // Count only the first finalized direct outcome, after persistence.
    if (!deferRetriesToQueue && !manualRetry && !previouslyFailed && status !== 'PENDING') {
      recordNotification(status === 'SENT' ? 'accepted' : 'failed', retryCount > 0);
    }
    if (status === 'SENT') {
      reportTelemetry('INFO', 'notification.delivery.accepted');
    } else if (status === 'PENDING') {
      reportTelemetry('WARN', 'notification.delivery.pending');
    } else {
      reportTelemetry('ERROR', 'notification.delivery.failed');
    }

    return {
      success: status === 'SENT',
      id: log.id,
      status,
      ...(eventId ? { retryable } : {}),
    };
  }
}
