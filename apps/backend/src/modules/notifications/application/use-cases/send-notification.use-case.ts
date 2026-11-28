import { Injectable } from '@nestjs/common';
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

@Injectable()
export class SendNotificationUseCase {
  private readonly maxRetries = 3;

  constructor(
    private readonly sender: NotificationSenderPort,
    private readonly notificationLogRepository: NotificationLogRepositoryPort,
  ) {}

  async execute(
    dto: SendNotificationDto,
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
    dto: SendNotificationDto,
    eventId: string | undefined,
    retryPending: boolean,
    deferRetriesToQueue: boolean,
    manualRetry: boolean,
  ) {
    let existingLog: NotificationLogRecord | null = null;
    if (eventId) {
      existingLog = await this.notificationLogRepository.findByEventId(eventId);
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
      }
    }

    let status: 'SENT' | 'PENDING' | 'FAILED' = 'SENT';
    let errorMessage: string | null = null;
    let retryCount = 0;
    const maxRetries = deferRetriesToQueue ? 0 : this.maxRetries;

    if (dto.channel === 'EMAIL') {
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
          await traceOperation('notification.smtp.send', () =>
            this.sender.send({
              channel: dto.channel as any,
              recipient: dto.recipient,
              subject: dto.subject,
              content: dto.content,
              ...(dto.attachments ? { attachments: dto.attachments } : {}),
              ...(eventId ? { messageId: `<${eventId}@movilidadurbana.local>` } : {}),
            }),
          );
          status = 'SENT';
          errorMessage = null;
          break;
        } catch (error) {
          errorMessage = error instanceof Error ? error.message : String(error);
          status = deferRetriesToQueue ? 'PENDING' : 'FAILED';
          if (attempt < maxRetries) {
            retryCount++;
            reportTelemetry('WARN', 'notification.smtp.retrying');
          }
        }
      }
    } else {
      status = 'FAILED';
      errorMessage = `No hay un proveedor configurado para el canal ${dto.channel}.`;
    }

    const previouslyFailed = existingLog?.status === 'FAILED';
    let log: Pick<NotificationLogRecord, 'id'>;
    try {
      log = existingLog
        ? await this.notificationLogRepository.update(existingLog.id, {
            status,
            retryCount: existingLog.retryCount + retryCount + 1,
            lastError: errorMessage,
          })
        : await this.notificationLogRepository.create({
            eventId: eventId || null,
            channel: dto.channel as any,
            recipient: dto.recipient,
            subject: dto.subject,
            content: dto.content,
            status,
            retryCount,
            lastError: errorMessage,
            referenceId: dto.referenceId,
            referenceType: dto.referenceType,
          });
    } catch (error) {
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
      ...(eventId ? { retryable: status !== 'SENT' } : {}),
    };
  }
}
