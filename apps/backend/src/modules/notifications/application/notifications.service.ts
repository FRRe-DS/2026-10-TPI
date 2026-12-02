import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { isEmail } from 'class-validator';
import { ContactDirectoryService } from './contact-directory.service';
import { TIPOS_EVENTO, isTipoEvento } from '../domain/event-types';
import {
  EnviarNotificacionUnificadaDto,
  NotificationChannelDto,
} from './dto/send-notification.dto';
import {
  SendNotificationCommand,
  SendNotificationUseCase,
} from './use-cases/send-notification.use-case';
import {
  NotificationLogRecord,
  NotificationLogRepositoryPort,
  NotificationStatus,
  UpdateNotificationLog,
} from '../domain/ports/notification-log.repository.port';
import {
  maskEmail,
  maskSensitiveText,
} from '../../../common/privacy-masking.util';

const STATUS_FROM_SPANISH: Record<string, NotificationStatus> = {
  PENDIENTE: 'PENDING',
  ENVIADA: 'SENT',
  FALLIDA: 'FAILED',
};

const STATUS_TO_SPANISH: Record<NotificationStatus, string> = {
  PENDING: 'PENDIENTE',
  SENT: 'ENVIADA',
  FAILED: 'FALLIDA',
};

const REF_TYPE_TO_SPANISH: Record<string, string> = {
  TRIP: 'VIAJE',
  VIAJE: 'VIAJE',
  RESERVATION: 'RESERVA',
  RESERVA: 'RESERVA',
  PAYMENT: 'PAGO',
  PAGO: 'PAGO',
};

const REF_TYPE_FROM_SPANISH: Record<string, string> = {
  VIAJE: 'TRIP',
  TRIP: 'TRIP',
  RESERVA: 'RESERVATION',
  RESERVATION: 'RESERVATION',
  PAGO: 'PAYMENT',
  PAYMENT: 'PAYMENT',
  OTRO: 'OTHER',
  OTHER: 'OTHER',
};

const isNotificationStatus = (status: string): status is NotificationStatus =>
  status === 'PENDING' || status === 'SENT' || status === 'FAILED';

export interface NotificationSendResult {
  success: boolean;
  id: string;
  status: NotificationStatus;
  duplicate?: boolean;
  retryable?: boolean;
}

export interface EventRegistrationResult {
  existing: boolean;
  conflict: boolean;
  receivedAt: string;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  private readonly processedEventFallback = new Map<
    string,
    { payloadHash: string; receivedAt: string }
  >();

  constructor(
    private readonly sendNotificationUseCase: SendNotificationUseCase,
    private readonly notificationLogRepository: NotificationLogRepositoryPort,
    @Optional() private readonly contactDirectory?: ContactDirectoryService,
  ) {}

  async registerOrVerifyEvent(
    eventId: string,
    payloadHash: string,
    receivedAtIso?: string,
  ): Promise<EventRegistrationResult> {
    const receivedAtDate = receivedAtIso ? new Date(receivedAtIso) : new Date();
    const fallbackReceivedAt = receivedAtDate.toISOString();

    if (
      this.notificationLogRepository.findProcessedEvent &&
      this.notificationLogRepository.createProcessedEvent
    ) {
      const existing =
        await this.notificationLogRepository.findProcessedEvent(eventId);
      if (existing) {
        return {
          existing: true,
          conflict: existing.payloadHash !== payloadHash,
          receivedAt: existing.receivedAt.toISOString(),
        };
      }

      try {
        const created =
          await this.notificationLogRepository.createProcessedEvent({
            eventId,
            payloadHash,
            receivedAt: receivedAtDate,
          });
        return {
          existing: false,
          conflict: false,
          receivedAt: created.receivedAt.toISOString(),
        };
      } catch (error: any) {
        if (error?.code === 'P2002' || String(error?.message).includes('unique')) {
          const fresh =
            await this.notificationLogRepository.findProcessedEvent(eventId);
          if (fresh) {
            return {
              existing: true,
              conflict: fresh.payloadHash !== payloadHash,
              receivedAt: fresh.receivedAt.toISOString(),
            };
          }
        }
        throw error;
      }
    }

    const existingFallback = this.processedEventFallback.get(eventId);
    if (existingFallback) {
      return {
        existing: true,
        conflict: existingFallback.payloadHash !== payloadHash,
        receivedAt: existingFallback.receivedAt,
      };
    }

    this.processedEventFallback.set(eventId, {
      payloadHash,
      receivedAt: fallbackReceivedAt,
    });
    return {
      existing: false,
      conflict: false,
      receivedAt: fallbackReceivedAt,
    };
  }

  async send(
    dto: SendNotificationCommand,
    eventId?: string,
    retryPending = false,
    deferRetriesToQueue = false,
    manualRetry = false,
  ): Promise<NotificationSendResult> {
    const maskedRecipient =
      dto.channel === NotificationChannelDto.EMAIL
        ? maskEmail(dto.recipient)
        : maskSensitiveText(dto.recipient);

    if (dto.failureReason) {
      this.logger.warn(
        `Registrando notificación [${dto.channel}] a ${maskedRecipient} sin medio de entrega disponible (${maskSensitiveText(dto.failureReason)}).`,
      );
    } else {
      this.logger.log(
        `Despachando notificación [${dto.channel}] a ${maskedRecipient} (asunto="${maskSensitiveText(dto.subject)}")`,
      );
    }
    if (manualRetry) {
      return this.sendNotificationUseCase.execute(
        dto,
        eventId,
        retryPending,
        deferRetriesToQueue,
        manualRetry,
      );
    }
    return this.sendNotificationUseCase.execute(
      dto,
      eventId,
      retryPending,
      deferRetriesToQueue,
    );
  }

  async markFailed(
    eventId: string,
    reason: string,
    recipientUserIds?: string[],
  ): Promise<void> {
    let logs: NotificationLogRecord[] = [];
    if (
      recipientUserIds &&
      recipientUserIds.length > 0 &&
      this.notificationLogRepository.findByEventAndRecipient
    ) {
      const results = await Promise.all(
        recipientUserIds.map((userId) =>
          this.notificationLogRepository.findByEventAndRecipient!(
            eventId,
            userId,
          ),
        ),
      );
      logs = results.filter(
        (log): log is NotificationLogRecord => log !== null,
      );
    } else if (this.notificationLogRepository.findAllByEventId) {
      logs = await this.notificationLogRepository.findAllByEventId(eventId);
      if (recipientUserIds && recipientUserIds.length > 0) {
        const targetSet = new Set(recipientUserIds);
        logs = logs.filter(
          (log) =>
            (log.recipientUserId && targetSet.has(log.recipientUserId)) ||
            targetSet.has(log.recipient),
        );
      }
    } else {
      const log = await this.notificationLogRepository.findByEventId(eventId);
      if (log) {
        logs = [log];
      }
    }

    if (logs.length === 0) {
      this.logger.warn(
        'No existe NotificationLog para el evento agotado; se conserva en la DLQ.',
      );
      return;
    }

    for (const log of logs) {
      if (log.status !== 'PENDING') {
        continue;
      }

      const update: UpdateNotificationLog = {
        status: 'FAILED',
        retryCount: log.retryCount,
        lastError: reason,
      };
      await this.notificationLogRepository.update(log.id, update);
    }
  }

  async getLogs(recipient?: string, status?: string) {
    let notificationStatus: NotificationStatus | undefined;
    if (status) {
      const normalized = STATUS_FROM_SPANISH[status.toUpperCase()] ?? status;
      if (!isNotificationStatus(normalized)) {
        throw new BadRequestException(`Estado de notificación inválido: ${status}`);
      }
      notificationStatus = normalized;
    }

    return this.notificationLogRepository.findMany({
      recipient,
      status: notificationStatus,
    });
  }

  // ─── Métodos Canónicos del Contrato Coordinado Definitivo (G10 + G7) ────────

  async enviarUnificada(dto: EnviarNotificacionUnificadaDto) {
    const channel = dto.canal ?? dto.channel ?? NotificationChannelDto.EMAIL;
    const rawRecipient = dto.recipient ?? dto.destinatario ?? dto.destinatarioId ?? '';
    const subject = dto.asunto ?? dto.subject ?? '';
    const content = dto.mensaje ?? dto.content ?? '';

    if (!rawRecipient.trim() || !subject.trim() || !content.trim()) {
      throw new BadRequestException(
        'Los campos destinatarioId/recipient, asunto/subject y mensaje/content son obligatorios.',
      );
    }

    const recipient = rawRecipient.trim();

    const rawRefType = dto.referencia?.tipo ?? dto.referenceType;
    const referenceType = rawRefType
      ? (REF_TYPE_FROM_SPANISH[rawRefType.toUpperCase()] ?? rawRefType)
      : undefined;
    const referenceId = dto.referencia?.id ?? dto.referenceId;

    const result = await this.send({
      channel,
      recipient,
      ...(dto.destinatarioId?.trim()
        ? { recipientUserId: dto.destinatarioId.trim() }
        : {}),
      subject,
      content,
      referenceId,
      referenceType,
    });

    const now = new Date().toISOString();
    return {
      notificacionId: result.id,
      id: result.id,
      destinatarioId: dto.destinatarioId ?? rawRecipient,
      canal: channel,
      asunto: subject,
      mensaje: content,
      estado: STATUS_TO_SPANISH[result.status] ?? result.status,
      status: result.status,
      success: result.success,
      intentos: 1,
      ...(referenceId
        ? {
            referencia: {
              tipo: REF_TYPE_TO_SPANISH[referenceType ?? ''] ?? referenceType ?? 'VIAJE',
              id: referenceId,
            },
          }
        : {}),
      creadoEn: now,
      ...(result.status === 'SENT' ? { enviadoEn: now } : {}),
    };
  }

  async listarPaginadas(params: {
    recipient?: string;
    status?: string;
    canal?: string;
    referenciaId?: string;
    tipoEvento?: string;
    page?: number;
    size?: number;
  }) {
    const page = Math.max(0, Number(params.page ?? 0) || 0);
    const size = Math.min(100, Math.max(1, Number(params.size ?? 20) || 20));

    let eventType: string | undefined;
    if (params.tipoEvento !== undefined && params.tipoEvento !== '') {
      const normalized = params.tipoEvento.trim().toUpperCase();
      if (!isTipoEvento(normalized)) {
        throw new BadRequestException(
          `tipoEvento inválido: ${params.tipoEvento}. Valores admitidos: ${TIPOS_EVENTO.join(', ')}.`,
        );
      }
      eventType = normalized;
    }

    // Filtros y paginación en la base: el total es el real, no un recorte en memoria.
    if (this.notificationLogRepository.findPage) {
      let status: NotificationStatus | undefined;
      if (params.status) {
        const normalized = STATUS_FROM_SPANISH[params.status.toUpperCase()] ?? params.status;
        if (!isNotificationStatus(normalized)) {
          throw new BadRequestException(`Estado de notificación inválido: ${params.status}`);
        }
        status = normalized;
      }
      const { items, total } = await this.notificationLogRepository.findPage(
        {
          recipient: params.recipient,
          status,
          channel: params.canal?.toUpperCase(),
          referenceId: params.referenciaId,
          eventType,
        },
        page,
        size,
      );
      const mappedPage = items.map((log) => this.toUnifiedNotification(log));
      return {
        page,
        size,
        totalElementos: total,
        totalPaginas: Math.max(1, Math.ceil(total / size)),
        items: mappedPage,
        elementos: mappedPage,
      };
    }

    let logs = await this.getLogs(params.recipient, params.status);

    if (params.canal) {
      const targetChannel = params.canal.toUpperCase();
      logs = logs.filter((log) => log.channel?.toUpperCase() === targetChannel);
    }
    if (params.referenciaId) {
      logs = logs.filter((log) => log.referenceId === params.referenciaId);
    }
    if (eventType) {
      logs = logs.filter((log) => log.eventType === eventType);
    }

    const totalElementos = logs.length;
    const totalPaginas = Math.max(1, Math.ceil(totalElementos / size));
    const slice = logs.slice(page * size, page * size + size);
    const mapped = slice.map((log) => this.toUnifiedNotification(log));

    return {
      page,
      size,
      totalElementos,
      totalPaginas,
      items: mapped,
      elementos: mapped,
    };
  }

  async findById(notificacionId: string) {
    const log = await this.findRawLogById(notificacionId);
    return this.toUnifiedNotification(log);
  }

  async getIntentos(notificacionId: string, page = 0, size = 20) {
    const log = await this.findRawLogById(notificacionId);
    const totalAttempts = Math.max(1, (log.retryCount ?? 0) + 1);
    const intentos = Array.from({ length: totalAttempts }, (_, idx) => {
      const isLast = idx === totalAttempts - 1;
      const resultado = isLast && log.status === 'SENT' ? 'EXITO' : 'ERROR';
      return {
        numero: idx + 1,
        canal: log.channel,
        resultado,
        ...(resultado === 'ERROR' && log.lastError ? { error: log.lastError } : {}),
        realizadoEn: (log.updatedAt ?? log.createdAt ?? new Date()).toISOString(),
      };
    });

    return {
      page,
      size,
      totalElementos: intentos.length,
      totalPaginas: 1,
      items: intentos,
      elementos: intentos,
    };
  }

  async retry(notificacionId: string) {
    const log = await this.findRawLogById(notificacionId);
    if (log.status !== 'FAILED') {
      throw new ConflictException({
        type: '/errores/notificacion-no-fallida',
        title: 'Solo se puede reintentar una notificación en estado FALLIDA',
        detail: `La notificación "${notificacionId}" se encuentra en estado ${STATUS_TO_SPANISH[log.status] ?? log.status} y no admite reintento manual.`,
      });
    }

    // Si falló por falta de email y la agenda de M8 ya conoce uno para ese usuario
    // (informado después por un evento o por su propio token), se reintenta por EMAIL.
    let channel = log.channel as NotificationChannelDto;
    let recipient = log.recipient;
    const hasValidEmail = channel === NotificationChannelDto.EMAIL && isEmail(recipient ?? '');
    const failedForMissingEmail =
      channel === NotificationChannelDto.EMAIL || /email/i.test(log.lastError ?? '');
    if (!hasValidEmail && failedForMissingEmail && log.recipientUserId && this.contactDirectory) {
      const knownEmail = await this.contactDirectory.findEmail(log.recipientUserId);
      if (knownEmail) {
        channel = NotificationChannelDto.EMAIL;
        recipient = knownEmail;
      }
    }

    const result = await this.send(
      {
        channel,
        recipient,
        ...(log.recipientUserId
          ? { recipientUserId: log.recipientUserId }
          : {}),
        subject: log.subject,
        content: log.content,
        referenceId: log.referenceId,
        referenceType: log.referenceType,
        ...(log.eventType ? { eventType: log.eventType } : {}),
      },
      log.eventId ?? undefined,
      true,
      false,
      true,
    );

    this.logger.log(
      `Reintento manual de notificación ${notificacionId} [${channel}] hacia ${channel === NotificationChannelDto.EMAIL ? maskEmail(recipient) : maskSensitiveText(recipient)} -> ${result.status}`,
    );

    return this.toUnifiedNotification({
      ...log,
      status: result.status,
      retryCount: (log.retryCount ?? 0) + 1,
      updatedAt: new Date(),
    });
  }

  private async findRawLogById(notificacionId: string): Promise<NotificationLogRecord> {
    let log: NotificationLogRecord | null = null;
    if (this.notificationLogRepository.findById) {
      log = await this.notificationLogRepository.findById(notificacionId);
    } else {
      const all = await this.notificationLogRepository.findMany();
      log = all.find((item) => item.id === notificacionId) ?? null;
    }

    if (!log) {
      throw new NotFoundException(`Notificación "${notificacionId}" no encontrada.`);
    }
    return log;
  }

  private toUnifiedNotification(log: NotificationLogRecord) {
    const createdIso =
      log.createdAt instanceof Date
        ? log.createdAt.toISOString()
        : new Date().toISOString();
    const updatedIso =
      log.updatedAt instanceof Date
        ? log.updatedAt.toISOString()
        : createdIso;

    return {
      notificacionId: log.id,
      id: log.id,
      ...(log.eventId ? { eventoId: log.eventId } : {}),
      ...(log.eventType ? { tipoEvento: log.eventType } : {}),
      destinatarioId: log.recipientUserId ?? log.recipient,
      recipient: log.recipient,
      canal: log.channel,
      channel: log.channel,
      asunto: log.subject,
      subject: log.subject,
      estado: STATUS_TO_SPANISH[log.status] ?? log.status,
      status: log.status,
      intentos: (log.retryCount ?? 0) + 1,
      retryCount: log.retryCount ?? 0,
      ...(log.referenceId
        ? {
            referencia: {
              tipo:
                REF_TYPE_TO_SPANISH[log.referenceType ?? ''] ??
                log.referenceType ??
                'VIAJE',
              id: log.referenceId,
            },
            referenceId: log.referenceId,
            referenceType: log.referenceType,
          }
        : {}),
      creadoEn: createdIso,
      createdAt: createdIso,
      ...(log.status === 'SENT' ? { enviadoEn: updatedIso } : {}),
      ...(log.lastError ? { ultimoError: log.lastError } : {}),
    };
  }
}
