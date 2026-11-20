import { Injectable } from '@nestjs/common';
import { recordNotification, reportTelemetry, traceOperation } from '../../../../observability/telemetry';
import { SendNotificationDto } from '../dto/send-notification.dto';
import { NotificationLogRepositoryPort } from '../../domain/ports/notification-log.repository.port';
import { NotificationSenderPort } from '../../domain/ports/notification-sender.port';

export type NotificationSource = 'direct' | 'rabbit' | 'manual';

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
    source: NotificationSource = 'direct',
  ) {
    return traceOperation(
      source === 'manual' ? 'notification.manual_retry' : 'notification.send',
      () => this.send(dto, eventId, retryPending, source),
    );
  }

  private async send(
    dto: SendNotificationDto,
    eventId: string | undefined,
    retryPending: boolean,
    source: NotificationSource,
  ) {
    if (eventId && this.notificationLogRepository.findByEventId) {
      const existing = await this.notificationLogRepository.findByEventId(eventId);
      if (existing) {
        if (existing.status === 'SENT') {
          reportTelemetry('INFO', 'notification.duplicate.sent');
          return {
            success: true,
            id: existing.id,
            status: 'SENT' as const,
            duplicate: true,
            retryable: false,
          };
        }
        if (existing.status === 'PENDING' && !retryPending) {
          reportTelemetry('INFO', 'notification.duplicate.pending');
          return {
            success: false,
            id: existing.id,
            status: 'PENDING' as const,
            duplicate: true,
            retryable: true,
          };
        }
      }
    }

    let status: 'SENT' | 'FAILED' = 'SENT';
    let errorMessage: string | null = null;
    let retryCount = 0;

    if (dto.channel === 'EMAIL') {
      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        try {
          await traceOperation('notification.smtp.send', () => this.sender.send({
            channel: dto.channel as any,
            recipient: dto.recipient,
            subject: dto.subject,
            content: dto.content,
            ...(dto.attachments ? { attachments: dto.attachments } : {}),
            ...(eventId ? { messageId: `<${eventId}@movilidadurbana.local>` } : {}),
          }));
          status = 'SENT';
          errorMessage = null;
          break;
        } catch (error) {
          errorMessage = error instanceof Error ? error.message : String(error);
          status = 'FAILED';
          if (attempt < this.maxRetries) {
            retryCount++;
            reportTelemetry('WARN', 'notification.smtp.retrying');
          }
        }
      }
    } else {
      status = 'FAILED';
      errorMessage = `No hay un proveedor configurado para el canal ${dto.channel}.`;
    }

    const log = await this.notificationLogRepository.create({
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
    }).catch((error: unknown) => {
      reportTelemetry('ERROR', 'notification.persistence.failed');
      throw error;
    });

    // Rabbit can retry a batch after it has already inserted FAILED under a unique eventId.
    // Its eventual outcome has no durable terminal transition; count neither result for Rabbit.
    // A manual reattempt also never enters these rates, even if it creates another row.
    if (source === 'direct') {
      recordNotification(status === 'SENT' ? 'accepted' : 'failed', retryCount > 0);
    }
    if (status === 'SENT') {
      reportTelemetry('INFO', 'notification.delivery.accepted');
    } else {
      reportTelemetry('ERROR', 'notification.delivery.failed');
    }

    return {
      success: status === 'SENT',
      id: log.id,
      status,
      ...(eventId ? { retryable: status === 'FAILED' } : {}),
    };
  }
}
