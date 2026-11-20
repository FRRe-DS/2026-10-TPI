import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { TripCompletedEvent } from '@g10-m8/contracts';
import { isEmail } from 'class-validator';
import {
  ChannelModel,
  ConfirmChannel,
  ConsumeMessage,
} from 'amqplib';
import * as amqp from 'amqplib';
import {
  getTraceHeaders,
  recordRabbit,
  reportTelemetry,
  traceOperation,
} from '../../../../observability/telemetry';
import { NotificationSendResult, NotificationsService } from '../../application/notifications.service';
import { NotificationChannelDto } from '../../application/dto/send-notification.dto';

@Injectable()
export class TripCompletedConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TripCompletedConsumer.name);
  private connection: ChannelModel | null = null;
  private channel: ConfirmChannel | null = null;
  private retryQueue = '';
  private failedQueue = '';
  private maxRetries = 3;
  private retryDelayMs = 30000;

  constructor(private readonly notificationsService: NotificationsService) {}

  async onModuleInit(): Promise<void> {
    const url = process.env.RABBITMQ_URL || 'amqp://localhost:5672';
    const queue = process.env.RABBITMQ_QUEUE || 'm8_notifications_queue';
    const exchange = process.env.RABBITMQ_EXCHANGE || 'urban_mobility_events';
    const exchangeType = process.env.RABBITMQ_EXCHANGE_TYPE || 'topic';
    const routingKey =
      process.env.RABBITMQ_TRIP_COMPLETED_ROUTING_KEY || 'trip.completed';
    this.retryQueue = `${queue}.retry`;
    this.failedQueue = `${queue}.failed`;
    this.maxRetries = this.readPositiveInteger(
      process.env.RABBITMQ_NOTIFICATION_MAX_RETRIES,
      3,
      'RABBITMQ_NOTIFICATION_MAX_RETRIES',
    );
    this.retryDelayMs = this.readPositiveInteger(
      process.env.RABBITMQ_NOTIFICATION_RETRY_DELAY_MS,
      30000,
      'RABBITMQ_NOTIFICATION_RETRY_DELAY_MS',
    );

    try {
      this.connection = await amqp.connect(url);
      this.connection.on('error', () => {
        reportTelemetry('ERROR', 'rabbit.notification.connection_failed');
        this.logger.error('rabbit.notification.connection_failed');
      });

      this.channel = await this.connection.createConfirmChannel();
      await this.channel.assertExchange(exchange, exchangeType, {
        durable: true,
      });
      await this.channel.assertQueue(queue, { durable: true });
      await this.channel.assertQueue(this.retryQueue, {
        durable: true,
        arguments: {
          'x-message-ttl': this.retryDelayMs,
          'x-dead-letter-exchange': exchange,
          'x-dead-letter-routing-key': routingKey,
        },
      });
      await this.channel.assertQueue(this.failedQueue, { durable: true });
      await this.channel.bindQueue(queue, exchange, routingKey);
      await this.channel.prefetch(1);
      await this.channel.consume(
        queue,
        (message) => {
          if (message) {
            void this.handleMessage(message);
          }
        },
        { noAck: false },
      );

      this.logger.log('rabbit.notification.ready');
    } catch (error) {
      reportTelemetry('ERROR', 'rabbit.notification.start_failed');
      this.logger.error('rabbit.notification.start_failed');
      await this.closeConnection();
      throw error;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.closeConnection();
  }

  private handleMessage(message: ConsumeMessage): Promise<void> {
    return traceOperation('rabbit.notification.consume', () => this.processMessage(message), {
      consumer: true,
      traceparent: message.properties.headers?.traceparent,
    });
  }

  private async processMessage(message: ConsumeMessage): Promise<void> {
    let event: unknown;
    try {
      event = JSON.parse(message.content.toString('utf8'));
    } catch {
      await this.rejectMalformedMessage(message, 'el contenido no es JSON válido');
      return;
    }

    if (this.isCoordinatedEventoEntrada(event)) {
      await this.handleCoordinatedEvent(message, event);
      return;
    }

    if (!this.isTripCompletedEvent(event)) {
      await this.rejectMalformedMessage(
        message,
        'el payload no cumple el contrato trip.completed',
      );
      return;
    }

    const { data } = event;
    const driverName = data.driverName || 'tu conductor';
    const amount = new Intl.NumberFormat('es-AR', {
      style: 'currency',
      currency: data.currency,
    }).format(data.totalFare);
    const content = [
      `Hola. Tu viaje ${data.tripId} con ${driverName} ha finalizado.`,
      `Origen: ${data.origin}.`,
      `Destino: ${data.destination}.`,
      `Total abonado: ${amount}.`,
    ].join(' ');

    try {
      const result = await this.notificationsService.send({
        channel: NotificationChannelDto.EMAIL,
        recipient: data.passengerEmail,
        subject: `Viaje finalizado: ${data.tripId}`,
        content,
        referenceId: data.tripId,
        referenceType: 'TRIP',
      }, event.eventId, this.getRetryCount(message) > 0, 'rabbit');

      if (result.success || (result.status === 'FAILED' && !result.retryable)) {
        this.ackProcessed(message, result);
        return;
      }

      await this.retryOrFail(
        message,
        result.status === 'PENDING'
          ? 'notificación en procesamiento por una entrega concurrente'
          : 'proveedor de notificaciones no disponible',
      );
    } catch (error) {
      reportTelemetry('ERROR', 'rabbit.notification.processing_failed');
      const details = error instanceof Error ? error.message : String(error);
      await this.retryOrFail(message, details);
    }
  }

  private isTripCompletedEvent(value: unknown): value is TripCompletedEvent {
    if (typeof value !== 'object' || value === null) {
      return false;
    }

    const event = value as Record<string, unknown>;
    const data = event.data;
    if (typeof data !== 'object' || data === null) {
      return false;
    }

    const payload = data as Record<string, unknown>;
    return (
      event.eventType === 'trip.completed' &&
      typeof event.eventId === 'string' &&
      typeof event.timestamp === 'string' &&
      typeof event.version === 'string' &&
      typeof payload.tripId === 'string' &&
      typeof payload.passengerEmail === 'string' &&
      isEmail(payload.passengerEmail) &&
      typeof payload.driverId === 'string' &&
      typeof payload.totalFare === 'number' &&
      Number.isFinite(payload.totalFare) &&
      typeof payload.currency === 'string' &&
      typeof payload.origin === 'string' &&
      typeof payload.destination === 'string' &&
      typeof payload.completedAt === 'string' &&
      (payload.driverName === undefined ||
        typeof payload.driverName === 'string')
    );
  }

  private isCoordinatedEventoEntrada(
    value: unknown,
  ): value is {
    eventoId: string;
    tipo: string;
    origen: string;
    ocurridoEn: string;
    viajeId?: string;
    reservaId?: string;
    pagoId?: string;
    destinatarios: Array<{
      usuarioId: string;
      rol: string;
      email?: string;
      telefono?: string;
      canalesPreferidos?: string[];
    }>;
    detalle?: {
      origen?: string;
      destino?: string;
      importe?: { monto: number; moneda: string };
    };
  } {
    if (typeof value !== 'object' || value === null) {
      return false;
    }
    const ev = value as Record<string, unknown>;
    return (
      typeof ev.eventoId === 'string' &&
      typeof ev.tipo === 'string' &&
      typeof ev.origen === 'string' &&
      typeof ev.ocurridoEn === 'string' &&
      Array.isArray(ev.destinatarios) &&
      ev.destinatarios.length > 0 &&
      Boolean(ev.viajeId || ev.reservaId || ev.pagoId)
    );
  }

  private async handleCoordinatedEvent(
    message: ConsumeMessage,
    event: {
      eventoId: string;
      tipo: string;
      origen: string;
      viajeId?: string;
      reservaId?: string;
      pagoId?: string;
      destinatarios: Array<{
        usuarioId: string;
        email?: string;
        canalesPreferidos?: string[];
      }>;
      detalle?: {
        origen?: string;
        destino?: string;
        importe?: { monto: number; moneda: string };
      };
    },
  ): Promise<void> {
    const dest = event.destinatarios[0];
    const recipient = dest.email || `${dest.usuarioId}@notificaciones.m8.local`;
    const referenceId = event.viajeId ?? event.reservaId ?? event.pagoId;
    const referenceType = event.viajeId
      ? 'TRIP'
      : event.reservaId
        ? 'RESERVATION'
        : 'PAYMENT';

    try {
      const result = await this.notificationsService.send(
        {
          channel: NotificationChannelDto.EMAIL,
          recipient,
          subject: `Notificación de ${event.tipo} (${event.origen})`,
          content: `Hito ${event.tipo} informado por ${event.origen} para referencia ${referenceId}.`,
          referenceId,
          referenceType,
        },
        event.eventoId,
        this.getRetryCount(message) > 0,
        'rabbit',
      );

      if (result.success || (result.status === 'FAILED' && !result.retryable)) {
        this.ackProcessed(message, result);
        return;
      }

      await this.retryOrFail(message, 'proveedor de notificaciones no disponible');
    } catch (error) {
      reportTelemetry('ERROR', 'rabbit.notification.processing_failed');
      const details = error instanceof Error ? error.message : String(error);
      await this.retryOrFail(message, details);
    }
  }

  private ackProcessed(message: ConsumeMessage, result: NotificationSendResult): void {
    if (result.success) {
      reportTelemetry('INFO', result.duplicate ? 'rabbit.notification.duplicate' : 'rabbit.notification.processed');
    } else {
      reportTelemetry('ERROR', 'rabbit.notification.not_retryable');
    }
    if (this.channel) {
      this.channel.ack(message);
      // This is a delivery disposition, not a logical notification outcome.
      recordRabbit('processed');
    }
  }

  private requeue(message: ConsumeMessage): void {
    reportTelemetry('ERROR', 'rabbit.notification.publish_failed');
    if (this.channel) {
      this.channel.nack(message, false, true);
      recordRabbit('requeued');
    }
  }

  private async rejectMalformedMessage(
    message: ConsumeMessage,
    reason: string,
  ): Promise<void> {
    reportTelemetry('ERROR', 'rabbit.notification.malformed');
    try {
      await this.publishToQueue(this.failedQueue, message, {
        'x-failure-reason': reason,
      });
      recordRabbit('malformed');
      this.channel?.ack(message);
    } catch {
      this.requeue(message);
    }
  }

  private async retryOrFail(message: ConsumeMessage, reason: string): Promise<void> {
    const retryCount = this.getRetryCount(message);

    try {
      if (retryCount < this.maxRetries) {
        await this.publishToQueue(this.retryQueue, message, {
          'x-notification-retry-count': retryCount + 1,
        });
        recordRabbit('retry');
        reportTelemetry('WARN', 'rabbit.notification.retry_scheduled');
      } else {
        await this.publishToQueue(this.failedQueue, message, {
          'x-notification-retry-count': retryCount,
          'x-failure-reason': reason,
        });
        recordRabbit('failed');
        reportTelemetry('ERROR', 'rabbit.notification.retries_exhausted');
      }
      this.channel?.ack(message);
    } catch {
      this.requeue(message);
    }
  }

  private async publishToQueue(
    queue: string,
    message: ConsumeMessage,
    additionalHeaders: Record<string, string | number>,
  ): Promise<void> {
    const channel = this.channel;
    if (!channel) {
      throw new Error('El canal RabbitMQ no está disponible.');
    }
    const { traceparent } = getTraceHeaders();
    channel.sendToQueue(queue, message.content, {
      persistent: true,
      contentType: message.properties.contentType,
      contentEncoding: message.properties.contentEncoding,
      correlationId: message.properties.correlationId,
      messageId: message.properties.messageId,
      headers: {
        ...message.properties.headers,
        ...additionalHeaders,
        ...(traceparent ? { traceparent } : {}),
      },
    });
    // Publisher confirms do not prove routing; leave the existing non-mandatory publish unchanged.
    await channel.waitForConfirms();
  }

  private getRetryCount(message: ConsumeMessage): number {
    const value = message.properties.headers?.['x-notification-retry-count'];
    return typeof value === 'number' && Number.isInteger(value) && value >= 0
      ? value
      : 0;
  }

  private readPositiveInteger(
    value: string | undefined,
    defaultValue: number,
    name: string,
  ): number {
    if (value === undefined) {
      return defaultValue;
    }
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 1) {
      throw new Error(`${name} debe ser un entero mayor a cero.`);
    }
    return parsed;
  }

  private async closeConnection(): Promise<void> {
    const channel = this.channel;
    const connection = this.connection;
    this.channel = null;
    this.connection = null;

    if (channel) {
      await channel.close();
    }
    if (connection) {
      await connection.close();
    }
  }
}
