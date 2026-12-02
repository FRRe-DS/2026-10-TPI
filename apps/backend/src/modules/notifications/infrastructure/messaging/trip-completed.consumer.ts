import {
  ConflictException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import type { EventoEntrada } from '@g10-m8/contracts';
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
import {
  type NotificationSendResult,
  NotificationsService,
} from '../../application/notifications.service';
import { NotificationChannelDto } from '../../application/dto/send-notification.dto';
import { computeCanonicalEventPayloadHash } from '../../application/event-idempotency.util';
import {
  resolveNotificationDeliveryTarget,
} from '../../application/notification-channel.resolver';
import { IssueReceiptUseCase } from '../../../documents/application/use-cases/issue-receipt.use-case';
import { evaluateEventReceiptEligibility } from '../../../documents/application/receipt-policy.util';
import { ContactDirectoryService } from '../../application/contact-directory.service';

/** Asuntos legibles para los hitos del viaje informados por M6 (llegada, inicio, cancelación). */
const TRIP_PROGRESS_SUBJECTS: Record<string, string> = {
  VIAJE_ARRIBO_CONDUCTOR: 'Tu conductor llegó al punto de encuentro',
  VIAJE_CONDUCTOR_LLEGA: 'Tu conductor llegó al punto de encuentro',
  VIAJE_INICIADO: 'Tu viaje comenzó',
  VIAJE_CANCELADO: 'Viaje cancelado',
};
import {
  isM6NativeEventCandidate,
  mapM6EventEnvelope,
} from './m6-event.mapper';
import { normalizarTipoEvento, tipoEventoDesdeClave } from '../../domain/event-types';

const EVENTO_TIPOS: readonly EventoEntrada['tipo'][] = [
  'VIAJE_SOLICITADO',
  'VIAJE_ASIGNADO',
  'VIAJE_ARRIBO_CONDUCTOR',
  'VIAJE_INICIADO',
  'VIAJE_CANCELADO',
  'VIAJE_FINALIZADO',
  'RESERVA_CREADA',
  'RESERVA_MODIFICADA',
  'RESERVA_CONFIRMADA',
  'RESERVA_RECORDATORIO',
  'RESERVA_ACTIVADA',
  'RESERVA_CANCELADA',
  'RESERVA_VENCIDA',
  'PAGO_CAPTURADO',
  'REINTEGRO_REGISTRADO',
];

const MAX_RABBITMQ_TTL_MS = 2 ** 32 - 1;
const MAX_NOTIFICATION_RETRIES = 3;
const INITIAL_RETRY_DELAY_MS = 30000;
const DEFAULT_M6_EXCHANGE = 'm6.events';
const DEFAULT_M6_ROUTING_KEYS = [
  'trip.created',
  'trip.arrived',
  'trip.started',
  'trip.completed',
  'trip.cancelled',
];

@Injectable()
export class TripCompletedConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TripCompletedConsumer.name);
  private connection: ChannelModel | null = null;
  private channel: ConfirmChannel | null = null;
  private exchange = '';
  private m6Exchange = '';
  private deadLetterExchange = '';
  private failedRoutingKey = '';
  private retryQueue = '';
  private readonly retryQueues = new Map<string, string>();
  private readonly m6RetryQueues = new Map<string, string>();
  private failedQueue = '';
  private readonly maxRetries = MAX_NOTIFICATION_RETRIES;
  private readonly retryDelayMs = INITIAL_RETRY_DELAY_MS;

  constructor(
    private readonly notificationsService: NotificationsService,
    @Optional() private readonly issueReceiptUseCase?: IssueReceiptUseCase,
    @Optional() private readonly contactDirectory?: ContactDirectoryService,
  ) {}

  async onModuleInit(): Promise<void> {
    const url = process.env.RABBITMQ_URL || 'amqp://localhost:5672';
    const queue = process.env.RABBITMQ_QUEUE || 'm8_notifications_queue';
    const exchange = process.env.RABBITMQ_EXCHANGE || 'urban_mobility_events';
    const exchangeType = process.env.RABBITMQ_EXCHANGE_TYPE || 'topic';
    this.exchange = exchange;
    this.deadLetterExchange =
      process.env.RABBITMQ_DLX_EXCHANGE || 'notifications.dlx';
    this.failedQueue =
      process.env.RABBITMQ_FAILED_QUEUE || 'notifications.failed';
    this.failedRoutingKey =
      process.env.RABBITMQ_FAILED_ROUTING_KEY || 'notifications.failed';
    const routingKey =
      process.env.RABBITMQ_TRIP_COMPLETED_ROUTING_KEY || 'trip.completed';

    const defaultReservationKeys = [
      'reservation.created',
      'reservation.confirmed',
      'reservation.reminder',
      'reservation.modified',
      'reservation.activated',
      'reservation.cancelled',
      'reservation.expired',
    ];
    const configuredReservationKeys = process.env.RABBITMQ_RESERVATION_ROUTING_KEYS
      ? process.env.RABBITMQ_RESERVATION_ROUTING_KEYS.split(',')
          .map((k) => k.trim())
          .filter(Boolean)
      : defaultReservationKeys;

    // Control de bindings redundantes:
    // Si se define un comodín como reservation.* o reservation.#,
    // se omiten los bindings individuales de reservation.<subclave>.
    const hasWildcard = configuredReservationKeys.some(
      (k) =>
        k === 'reservation.*' ||
        k === 'reservation.#' ||
        k === 'reservation.*.*',
    );
    const reservationKeys = hasWildcard
      ? configuredReservationKeys.filter(
          (k) =>
            !k.startsWith('reservation.') ||
            k.includes('*') ||
            k.includes('#'),
        )
      : configuredReservationKeys;

    const m6Exchange =
      process.env.RABBITMQ_M6_EXCHANGE !== undefined
        ? process.env.RABBITMQ_M6_EXCHANGE.trim()
        : DEFAULT_M6_EXCHANGE;
    const m6ExchangeType = process.env.RABBITMQ_M6_EXCHANGE_TYPE || 'topic';
    const configuredM6Keys = process.env.RABBITMQ_M6_ROUTING_KEYS
      ? process.env.RABBITMQ_M6_ROUTING_KEYS.split(',')
          .map((k) => k.trim())
          .filter(Boolean)
      : DEFAULT_M6_ROUTING_KEYS;
    const m6RoutingKeys = Array.from(new Set(configuredM6Keys));
    this.m6Exchange = m6Exchange;

    const sameExchangeAsM6 = Boolean(m6Exchange) && m6Exchange === exchange;
    const routingKeys = Array.from(
      new Set([
        routingKey,
        'trip.assigned',
        'driver.arrived',
        'trip.cancelled',
        'payment.captured',
        ...reservationKeys,
        ...(sameExchangeAsM6 ? m6RoutingKeys : []),
      ]),
    );
    this.retryQueue = `${queue}.retry`;
    this.getRetryDelayMs(this.maxRetries);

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
      if (m6Exchange && !sameExchangeAsM6) {
        await this.channel.assertExchange(m6Exchange, m6ExchangeType, {
          durable: true,
        });
      }
      await this.channel.assertExchange(this.deadLetterExchange, 'direct', {
        durable: true,
      });
      await this.channel.assertQueue(queue, { durable: true });
      this.retryQueues.clear();
      this.m6RetryQueues.clear();
      for (const [index, key] of routingKeys.entries()) {
        const retryQueue =
          index === 0
            ? this.retryQueue
            : `${queue}.retry.${key.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
        this.retryQueues.set(key, retryQueue);
        const retryArgs: Record<string, unknown> = {
          'x-message-ttl': this.retryDelayMs,
          'x-dead-letter-exchange': exchange,
        };
        // Para patrones comodín no se fija x-dead-letter-routing-key,
        // permitiendo a RabbitMQ reenviar el mensaje con su routing key original.
        if (!key.includes('*') && !key.includes('#')) {
          retryArgs['x-dead-letter-routing-key'] = key;
        }
        await this.channel.assertQueue(retryQueue, {
          durable: true,
          arguments: retryArgs,
        });
      }
      if (m6Exchange && !sameExchangeAsM6) {
        for (const key of m6RoutingKeys) {
          const retryQueue = `${queue}.retry.m6.${key.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
          this.m6RetryQueues.set(key, retryQueue);
          const retryArgs: Record<string, unknown> = {
            'x-message-ttl': this.retryDelayMs,
            'x-dead-letter-exchange': m6Exchange,
          };
          if (!key.includes('*') && !key.includes('#')) {
            retryArgs['x-dead-letter-routing-key'] = key;
          }
          await this.channel.assertQueue(retryQueue, {
            durable: true,
            arguments: retryArgs,
          });
        }
      }
      await this.channel.assertQueue(this.failedQueue, { durable: true });
      await this.channel.bindQueue(
        this.failedQueue,
        this.deadLetterExchange,
        this.failedRoutingKey,
      );
      for (const key of routingKeys) {
        await this.channel.bindQueue(queue, exchange, key);
      }
      if (m6Exchange && !sameExchangeAsM6) {
        for (const key of m6RoutingKeys) {
          await this.channel.bindQueue(queue, m6Exchange, key);
        }
      }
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

      this.logger.log(
        `rabbit.notification.ready (${exchange}: ${routingKeys.join(', ')})`,
      );
      if (m6Exchange && !sameExchangeAsM6 && m6RoutingKeys.length > 0) {
        this.logger.log(
          `Escuchando exchange M6 ${m6Exchange} (${m6RoutingKeys.join(', ')}) en la cola durable ${queue}`,
        );
      }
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

    if (isM6NativeEventCandidate(event)) {
      const mapped = mapM6EventEnvelope(event);
      if (mapped.kind === 'invalid') {
        await this.rejectMalformedMessage(message, mapped.reason);
        return;
      }
      if (mapped.kind === 'ignored') {
        this.logger.log(
          `Evento nativo M6 ${mapped.eventType} (${mapped.eventId}, viaje ${mapped.tripId}) omitido explícitamente: ${mapped.reason}`,
        );
        this.channel?.ack(message);
        return;
      }
      await this.handleCoordinatedEvent(message, mapped.evento, false);
      return;
    }

    if (
      this.isRecord(event) &&
      this.isMappedCanonicalEventType(event.eventType)
    ) {
      const mappedEvent = this.mapCanonicalEventToEventoEntrada(event);
      if (!mappedEvent) {
        await this.rejectMalformedMessage(
          message,
          'el payload no cumple el contrato del evento canónico para EventoEntrada',
        );
        return;
      }
      await this.handleCoordinatedEvent(
        message,
        mappedEvent,
        event.eventType === 'trip.completed',
        event.eventType === 'trip.completed' && this.isRecord(event.data)
          ? (this.getString(event.data.driverName) ?? undefined)
          : undefined,
      );
      return;
    }

    const notification = this.getCanonicalNotification(event);
    if (!notification) {
      await this.rejectMalformedMessage(
        message,
        'el payload no cumple un contrato canónico de viajes o reservas',
      );
      return;
    }

    try {
      const result = await this.notificationsService.send(
        {
          ...notification.dto,
          channel: NotificationChannelDto.EMAIL,
        },
        notification.eventId,
        this.getRetryCount(message) > 0,
        true,
      );

      if (
        result.success ||
        (result.status === 'FAILED' && !result.retryable)
      ) {
        this.ackProcessed(message, result);
        return;
      }

      await this.retryOrFail(
        message,
        notification.eventId,
        result.status === 'PENDING'
          ? 'notificación en procesamiento por una entrega concurrente'
          : 'proveedor de notificaciones no disponible',
      );
    } catch (error) {
      reportTelemetry('ERROR', 'rabbit.notification.processing_failed');
      const details = error instanceof Error ? error.message : String(error);
      await this.retryOrFail(message, notification.eventId, details);
    }
  }

  private mapCanonicalEventToEventoEntrada(
    value: unknown,
  ): EventoEntrada | null {
    if (!this.isRecord(value)) {
      return null;
    }

    const event = value;
    if (!this.isRecord(event.data)) {
      return null;
    }
    const data = event.data;
    const eventId = this.getString(event.eventId);
    const occurredAt = this.getString(event.timestamp);
    if (
      !eventId ||
      !this.getString(event.version) ||
      !occurredAt ||
      !this.isMappedCanonicalEventType(event.eventType)
    ) {
      return null;
    }

    const eventTypeLower = (event.eventType as string).toLowerCase();

    if (
      eventTypeLower === 'trip.completed' ||
      eventTypeLower === 'viaje_finalizado'
    ) {
      const tripId = this.getString(data.tripId);
      const passengerId = this.getString(data.passengerId);
      const passengerEmail = this.getString(data.passengerEmail);
      const origin = this.getString(data.origin);
      const destination = this.getString(data.destination);
      const currency = this.getString(data.currency);
      if (
        !tripId ||
        !passengerId ||
        !passengerEmail ||
        !isEmail(passengerEmail) ||
        !this.getString(data.driverId) ||
        !origin ||
        !destination ||
        !this.getString(data.completedAt) ||
        !currency ||
        !/^[A-Z]{3}$/.test(currency) ||
        typeof data.totalFare !== 'number' ||
        !Number.isFinite(data.totalFare) ||
        data.totalFare < 0
      ) {
        return null;
      }
      return {
        eventoId: eventId,
        tipo: 'VIAJE_FINALIZADO',
        origen: 'M6',
        ocurridoEn: occurredAt,
        viajeId: tripId,
        destinatarios: [
          {
            usuarioId: passengerId,
            rol: 'CLIENTE',
            email: passengerEmail,
            canalesPreferidos: ['EMAIL'],
          },
        ],
        detalle: {
          origen: origin,
          destino: destination,
          importe: { monto: data.totalFare, moneda: currency },
        },
      };
    }

    if (
      eventTypeLower === 'payment.captured' ||
      eventTypeLower === 'pago_capturado'
    ) {
      const paymentId = this.getString(data.paymentId);
      const userId = this.getString(data.userId);
      const userEmail = this.getString(data.userEmail);
      const currency = this.getString(data.currency);
      const paymentMethod = this.getString(data.paymentMethod);
      if (
        !paymentId ||
        !userId ||
        !userEmail ||
        !isEmail(userEmail) ||
        !currency ||
        !/^[A-Z]{3}$/.test(currency) ||
        !paymentMethod ||
        !this.getString(data.capturedAt) ||
        typeof data.amount !== 'number' ||
        !Number.isFinite(data.amount) ||
        data.amount < 0 ||
        (data.tripId !== undefined && !this.getString(data.tripId)) ||
        (data.reservationId !== undefined &&
          !this.getString(data.reservationId))
      ) {
        return null;
      }
      return {
        eventoId: eventId,
        tipo: 'PAGO_CAPTURADO',
        origen: 'M7',
        ocurridoEn: occurredAt,
        ...(typeof data.tripId === 'string' ? { viajeId: data.tripId } : {}),
        ...(typeof data.reservationId === 'string'
          ? { reservaId: data.reservationId }
          : {}),
        pagoId: paymentId,
        destinatarios: [
          {
            usuarioId: userId,
            rol: 'CLIENTE',
            email: userEmail,
            canalesPreferidos: ['EMAIL'],
          },
        ],
        detalle: {
          motivo: `Método de pago: ${paymentMethod}`,
          importe: { monto: data.amount, moneda: currency },
        },
      };
    }

    // Eventos canónicos de reservas (M9)
    let tipo: EventoEntrada['tipo'] | null = null;
    if (
      eventTypeLower === 'reservation.created' ||
      eventTypeLower === 'reserva.creada' ||
      eventTypeLower === 'reserva_creada'
    ) {
      tipo = 'RESERVA_CREADA';
    } else if (
      eventTypeLower === 'reservation.modified' ||
      eventTypeLower === 'reservation.updated' ||
      eventTypeLower === 'reserva.modificada' ||
      eventTypeLower === 'reserva_modificada'
    ) {
      tipo = 'RESERVA_MODIFICADA';
    } else if (
      eventTypeLower === 'reservation.confirmed' ||
      eventTypeLower === 'reserva.confirmada' ||
      eventTypeLower === 'reserva_confirmada'
    ) {
      tipo = 'RESERVA_CONFIRMADA';
    } else if (
      eventTypeLower === 'reservation.reminder' ||
      eventTypeLower === 'reserva.recordatorio' ||
      eventTypeLower === 'reserva_recordatorio'
    ) {
      tipo = 'RESERVA_RECORDATORIO';
    } else if (
      eventTypeLower === 'reservation.activated' ||
      eventTypeLower === 'reserva.activada' ||
      eventTypeLower === 'reserva_activada'
    ) {
      tipo = 'RESERVA_ACTIVADA';
    } else if (
      eventTypeLower === 'reservation.cancelled' ||
      eventTypeLower === 'reservation.canceled' ||
      eventTypeLower === 'reserva.cancelada' ||
      eventTypeLower === 'reserva_cancelada'
    ) {
      tipo = 'RESERVA_CANCELADA';
    } else if (
      eventTypeLower === 'reservation.expired' ||
      eventTypeLower === 'reserva.vencida' ||
      eventTypeLower === 'reserva_vencida'
    ) {
      tipo = 'RESERVA_VENCIDA';
    }

    if (!tipo) {
      return null;
    }

    const reservationId = this.getString(data.reservationId);
    const passengerEmail = this.getString(data.passengerEmail);
    if (!reservationId || !passengerEmail || !isEmail(passengerEmail)) {
      return null;
    }
    const passengerId =
      this.getString(data.passengerId) ??
      this.getString(data.userId) ??
      passengerEmail;

    const scheduledPickupTime = this.getString(data.scheduledPickupTime);
    const origin = this.getString(data.origin);
    const destination = this.getString(data.destination);
    const currency = this.getString(data.currency);

    if (
      (data.scheduledPickupTime !== undefined && !scheduledPickupTime) ||
      (data.origin !== undefined && !origin) ||
      (data.destination !== undefined && !destination) ||
      (data.vehicleType !== undefined &&
        typeof data.vehicleType !== 'string') ||
      (data.estimatedFare !== undefined &&
        (typeof data.estimatedFare !== 'number' ||
          !Number.isFinite(data.estimatedFare) ||
          data.estimatedFare < 0)) ||
      (data.currency !== undefined &&
        (!currency || !/^[A-Z]{3}$/.test(currency))) ||
      (data.minutesUntilPickup !== undefined &&
        (typeof data.minutesUntilPickup !== 'number' ||
          !Number.isFinite(data.minutesUntilPickup) ||
          data.minutesUntilPickup < 0)) ||
      (data.reason !== undefined && typeof data.reason !== 'string') ||
      (data.cancelledBy !== undefined && typeof data.cancelledBy !== 'string')
    ) {
      return null;
    }

    let motivo: string | undefined;
    if (
      tipo === 'RESERVA_RECORDATORIO' &&
      typeof data.minutesUntilPickup === 'number'
    ) {
      motivo = `Faltan ${data.minutesUntilPickup} minutos para la recogida`;
    } else if (tipo === 'RESERVA_CANCELADA') {
      const reasonStr = typeof data.reason === 'string' ? data.reason : '';
      const byStr =
        typeof data.cancelledBy === 'string' ? `por ${data.cancelledBy}` : '';
      motivo = [
        byStr ? `Cancelada ${byStr}` : 'Cancelada',
        reasonStr ? `(${reasonStr})` : '',
      ]
        .filter(Boolean)
        .join(' ');
    } else if (typeof data.reason === 'string') {
      motivo = data.reason;
    }

    const vehicleTypeMapped =
      data.vehicleType === 'AUTO' || data.vehicleType === 'MOTO'
        ? data.vehicleType
        : undefined;

    return {
      eventoId: eventId,
      tipo,
      origen: 'M9',
      ocurridoEn: occurredAt,
      reservaId: reservationId,
      destinatarios: [
        {
          usuarioId: passengerId,
          rol: 'CLIENTE',
          email: passengerEmail,
          canalesPreferidos: ['EMAIL'],
        },
      ],
      detalle: {
        ...(origin ? { origen: origin } : {}),
        ...(destination ? { destino: destination } : {}),
        ...(scheduledPickupTime
          ? { fechaProgramada: scheduledPickupTime }
          : {}),
        ...(vehicleTypeMapped ? { tipoVehiculo: vehicleTypeMapped } : {}),
        ...(typeof data.estimatedFare === 'number'
          ? {
              importe: {
                monto: data.estimatedFare,
                moneda: currency ?? 'ARS',
              },
            }
          : {}),
        ...(motivo ? { motivo } : {}),
      },
    };
  }

  private getCanonicalNotification(value: unknown): {
    eventId: string;
    dto: {
      recipient: string;
      subject: string;
      content: string;
      referenceId: string;
      referenceType: 'TRIP' | 'RESERVATION';
      eventType?: string;
    };
  } | null {
    if (!this.isRecord(value)) {
      return null;
    }

    const event = value;
    if (!this.isRecord(event.data)) {
      return null;
    }
    const data = event.data;
    const passengerEmail = this.getString(data.passengerEmail);
    if (
      typeof event.eventId !== 'string' ||
      typeof event.eventType !== 'string' ||
      typeof event.timestamp !== 'string' ||
      typeof event.version !== 'string' ||
      !passengerEmail ||
      !isEmail(passengerEmail)
    ) {
      return null;
    }

    const tripId = this.getString(data.tripId);
    let subject: string;
    let content: string;
    let referenceId: string;
    let referenceType: 'TRIP' | 'RESERVATION';

    switch (event.eventType) {
      case 'trip.assigned':
        if (
          !tripId ||
          !this.getString(data.driverId) ||
          !this.getString(data.driverName) ||
          !this.getString(data.vehicleModel) ||
          !this.getString(data.vehiclePlate) ||
          typeof data.estimatedArrivalMinutes !== 'number' ||
          !Number.isFinite(data.estimatedArrivalMinutes)
        ) {
          return null;
        }
        subject = `Conductor asignado al viaje: ${tripId}`;
        content = [
          `Hola. ${String(data.driverName)} fue asignado a tu viaje ${tripId}`,
          `en un vehículo ${String(data.vehicleModel)} (${String(data.vehiclePlate)}).`,
          `Llegará en aproximadamente ${data.estimatedArrivalMinutes} minutos.`,
        ].join(' ');
        referenceId = tripId;
        referenceType = 'TRIP';
        break;
      case 'driver.arrived': {
        const pickupLocation = this.getString(data.pickupLocation);
        if (
          !tripId ||
          !pickupLocation ||
          !this.getString(data.arrivedAt)
        ) {
          return null;
        }
        subject = `Tu conductor llegó: ${tripId}`;
        content = `Hola. Tu conductor llegó al punto de encuentro ${pickupLocation} para el viaje ${tripId}.`;
        referenceId = tripId;
        referenceType = 'TRIP';
        break;
      }
      case 'trip.cancelled':
        if (!tripId) {
          return null;
        }
        const cancelledBy = data.cancelledBy;
        if (
          cancelledBy !== 'PASSENGER' &&
          cancelledBy !== 'DRIVER' &&
          cancelledBy !== 'SYSTEM'
        ) {
          return null;
        }
        if (
          (data.reason !== undefined && typeof data.reason !== 'string') ||
          (data.cancellationFee !== undefined &&
            (typeof data.cancellationFee !== 'number' ||
              !Number.isFinite(data.cancellationFee)))
        ) {
          return null;
        }
        subject = `Viaje cancelado: ${tripId}`;
        content = [
          `Hola. El viaje ${tripId} fue cancelado por ${cancelledBy.toLowerCase()}.`,
          typeof data.reason === 'string' ? `Motivo: ${data.reason}.` : '',
          typeof data.cancellationFee === 'number'
            ? `Cargo de cancelación: ${data.cancellationFee}.`
            : '',
        ]
          .filter(Boolean)
          .join(' ');
        referenceId = tripId;
        referenceType = 'TRIP';
        break;
      default:
        return null;
    }

    return {
      eventId: event.eventId,
      dto: {
        recipient: passengerEmail,
        subject,
        content,
        referenceId,
        referenceType,
        eventType: tipoEventoDesdeClave(event.eventType),
      },
    };
  }

  private isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
  }

  private isMappedCanonicalEventType(value: unknown): boolean {
    if (typeof value !== 'string') {
      return false;
    }
    const v = value.toLowerCase();
    return (
      v === 'trip.completed' ||
      v === 'viaje_finalizado' ||
      v === 'payment.captured' ||
      v === 'pago_capturado' ||
      v === 'reservation.created' ||
      v === 'reserva.creada' ||
      v === 'reserva_creada' ||
      v === 'reservation.modified' ||
      v === 'reservation.updated' ||
      v === 'reserva.modificada' ||
      v === 'reserva_modificada' ||
      v === 'reservation.confirmed' ||
      v === 'reserva.confirmada' ||
      v === 'reserva_confirmada' ||
      v === 'reservation.reminder' ||
      v === 'reserva.recordatorio' ||
      v === 'reserva_recordatorio' ||
      v === 'reservation.activated' ||
      v === 'reserva.activada' ||
      v === 'reserva_activada' ||
      v === 'reservation.cancelled' ||
      v === 'reservation.canceled' ||
      v === 'reserva.cancelada' ||
      v === 'reserva_cancelada' ||
      v === 'reservation.expired' ||
      v === 'reserva.vencida' ||
      v === 'reserva_vencida'
    );
  }

  private getString(value: unknown): string | null {
    return typeof value === 'string' && value.length > 0 ? value : null;
  }

  private isCoordinatedEventoEntrada(
    value: unknown,
  ): value is EventoEntrada {
    if (!this.isRecord(value)) {
      return false;
    }
    const ev = value;
    const destinatarios = ev.destinatarios;
    return (
      Boolean(this.getString(ev.eventoId)) &&
      this.isEventoTipo(ev.tipo) &&
      (ev.origen === 'M5' ||
        ev.origen === 'M6' ||
        ev.origen === 'M7' ||
        ev.origen === 'M9') &&
      Boolean(this.getString(ev.ocurridoEn)) &&
      (Boolean(this.getString(ev.viajeId)) ||
        Boolean(this.getString(ev.reservaId)) ||
        Boolean(this.getString(ev.pagoId))) &&
      Array.isArray(destinatarios) &&
      destinatarios.length > 0 &&
      destinatarios.every(
        (destinatario) =>
          this.isRecord(destinatario) &&
          Boolean(this.getString(destinatario.usuarioId)) &&
          (destinatario.rol === 'CLIENTE' ||
            destinatario.rol === 'CONDUCTOR') &&
          (destinatario.email === undefined ||
            destinatario.email === null ||
            typeof destinatario.email === 'string') &&
          (destinatario.telefono === undefined ||
            destinatario.telefono === null ||
            typeof destinatario.telefono === 'string') &&
          (destinatario.canalesPreferidos === undefined ||
            destinatario.canalesPreferidos === null ||
            (Array.isArray(destinatario.canalesPreferidos) &&
              destinatario.canalesPreferidos.every(
                (channel) =>
                  channel === 'EMAIL' ||
                  channel === 'SMS' ||
                  channel === 'PUSH',
              ))),
      ) &&
      (ev.detalle === undefined ||
        ev.detalle === null ||
        this.isValidEventoDetalle(ev.detalle))
    );
  }

  private isEventoTipo(value: unknown): value is EventoEntrada['tipo'] {
    return (
      typeof value === 'string' &&
      EVENTO_TIPOS.some((eventType) => eventType === value)
    );
  }

  private isValidEventoDetalle(value: unknown): boolean {
    if (!this.isRecord(value)) {
      return false;
    }
    return (
      ['origen', 'destino', 'fechaProgramada', 'zonaHoraria', 'motivo'].every(
        (key) => value[key] === undefined || typeof value[key] === 'string',
      ) &&
      (value.tipoVehiculo === undefined ||
        value.tipoVehiculo === 'AUTO' ||
        value.tipoVehiculo === 'MOTO') &&
      (value.importe === undefined ||
        (this.isRecord(value.importe) &&
          typeof value.importe.monto === 'number' &&
          Number.isFinite(value.importe.monto) &&
          value.importe.monto >= 0 &&
          typeof value.importe.moneda === 'string' &&
          /^[A-Z]{3}$/.test(value.importe.moneda)))
    );
  }

  private async handleCoordinatedEvent(
    message: ConsumeMessage,
    event: EventoEntrada,
    registerTripReceipt = false,
    driverName?: string,
  ): Promise<void> {
    const clienteDest =
      event.destinatarios.find((d) => d.rol?.toUpperCase() === 'CLIENTE') ??
      event.destinatarios[0];
    const referenceId = event.viajeId ?? event.reservaId ?? event.pagoId;
    const referenceType = event.viajeId
      ? 'TRIP'
      : event.reservaId
        ? 'RESERVATION'
        : 'PAYMENT';
    const subject =
      event.tipo === 'VIAJE_FINALIZADO'
        ? `Viaje finalizado: ${referenceId}`
        : event.tipo === 'RESERVA_CREADA'
          ? `Reserva creada: ${referenceId}`
          : event.tipo === 'RESERVA_CONFIRMADA'
            ? `Reserva confirmada: ${referenceId}`
            : event.tipo === 'RESERVA_RECORDATORIO'
              ? `Recordatorio de reserva: ${referenceId}`
              : event.tipo === 'RESERVA_MODIFICADA'
                ? `Reserva modificada: ${referenceId}`
                : event.tipo === 'RESERVA_ACTIVADA'
                  ? `Reserva activada: ${referenceId}`
                  : event.tipo === 'RESERVA_CANCELADA'
                    ? `Reserva cancelada: ${referenceId}`
                    : event.tipo === 'RESERVA_VENCIDA'
                      ? `Reserva vencida: ${referenceId}`
                      : event.tipo === 'PAGO_CAPTURADO'
                        ? `Pago capturado: ${referenceId}`
                        : TRIP_PROGRESS_SUBJECTS[event.tipo]
                          ? `${TRIP_PROGRESS_SUBJECTS[event.tipo]}: ${referenceId}`
                          : `Notificación de ${event.tipo} (${event.origen})`;

    const contentParts = [
      `Hito ${event.tipo} informado por ${event.origen} para referencia ${referenceId}.`,
    ];
    if (event.detalle?.origen && event.detalle.destino) {
      contentParts.push(
        `Trayecto: ${event.detalle.origen} -> ${event.detalle.destino}.`,
      );
    }
    if (event.detalle?.fechaProgramada) {
      contentParts.push(
        `Fecha programada: ${event.detalle.fechaProgramada}.`,
      );
    }
    if (event.detalle?.tipoVehiculo) {
      contentParts.push(`Tipo de vehículo: ${event.detalle.tipoVehiculo}.`);
    }
    if (event.detalle?.importe) {
      const { monto, moneda } = event.detalle.importe;
      contentParts.push(
        event.tipo === 'VIAJE_FINALIZADO'
          ? `Total abonado: ${moneda} ${monto}.`
          : `Importe: ${moneda} ${monto}.`,
      );
    }
    if (event.detalle?.motivo) {
      contentParts.push(`Detalle: ${event.detalle.motivo}.`);
    }

    try {
      // Idempotencia a nivel de evento completo compartida con REST (detecta conflicto por mismo eventoId con cuerpo distinto)
      const payloadHash = computeCanonicalEventPayloadHash(event);
      if (
        typeof this.notificationsService.registerOrVerifyEvent === 'function'
      ) {
        const registration =
          await this.notificationsService.registerOrVerifyEvent(
            event.eventoId,
            payloadHash,
          );
        if (registration.conflict) {
          await this.rejectMalformedMessage(
            message,
            'conflicto de idempotencia: el eventoId ya fue registrado con un contenido diferente',
          );
          return;
        }
      }

      // Agenda de contactos de M8: completar el email de los destinatarios que llegan solo con
      // usuarioId y rol (eventos nativos de M6, M7). Después del hash de idempotencia.
      if (this.contactDirectory) {
        event = {
          ...event,
          destinatarios: await this.contactDirectory.completeRecipients(event.destinatarios),
        };
      }

      const receiptEligibility = evaluateEventReceiptEligibility(
        event,
        driverName,
      );
      const receiptClienteDest =
        receiptEligibility.eligible &&
        receiptEligibility.clienteDestIndex !== undefined
          ? event.destinatarios[receiptEligibility.clienteDestIndex]
          : undefined;

      const baseContent = contentParts.join(' ');
      let clienteContent = baseContent;
      let pdfAttachment:
        | { filename: string; content: Buffer; contentType: string }
        | undefined;

      if (
        this.issueReceiptUseCase &&
        receiptEligibility.eligible &&
        receiptEligibility.data
      ) {
        try {
          const issued = await this.issueReceiptUseCase.execute(
            receiptEligibility.data,
          );
          clienteContent = `${baseContent} Comprobante emitido: ${issued.receipt.receiptCode}.`;
          this.logger.log('Comprobante registrado.');
          if (issued.pdf) {
            pdfAttachment = {
              filename: `comprobante-${issued.receipt.receiptCode}.pdf`,
              content: issued.pdf,
              contentType: 'application/pdf',
            };
          } else {
            this.logger.warn('Comprobante registrado sin PDF generado.');
          }
        } catch (receiptError) {
          if (receiptError instanceof ConflictException) {
            const details =
              receiptError instanceof Error
                ? receiptError.message
                : String(receiptError);
            await this.rejectMalformedMessage(
              message,
              `conflicto financiero al emitir comprobante: ${details}`,
            );
            return;
          }
          throw receiptError;
        }
      } else if (
        !receiptEligibility.eligible &&
        this.issueReceiptUseCase &&
        (event.tipo === 'VIAJE_FINALIZADO' ||
          event.tipo === 'PAGO_CAPTURADO' ||
          event.tipo === 'REINTEGRO_REGISTRADO')
      ) {
        this.logger.warn(
          `Evento ${event.eventoId} (${event.tipo}): no se emite comprobante - ${receiptEligibility.reason}`,
        );
      }

      const isRetryAttempt = this.getRetryCount(message) > 0;
      const seenUserIds = new Set<string>();
      const pendingRetryUsers: string[] = [];
      let unexpectedError: string | null = null;
      let lastOutcome: NotificationSendResult | null = null;
      let hadNonRetryableFailure = false;
      let allDuplicates = true;

      for (const dest of event.destinatarios) {
        const userId = dest.usuarioId.trim();
        if (seenUserIds.has(userId)) {
          continue;
        }
        seenUserIds.add(userId);

        const resolved = resolveNotificationDeliveryTarget(dest);
        const isReceiptOwner =
          Boolean(receiptClienteDest) &&
          dest === receiptClienteDest &&
          dest.rol?.toUpperCase() !== 'CONDUCTOR';
        const shouldAttachPdf =
          Boolean(pdfAttachment) &&
          isReceiptOwner &&
          resolved.channel === NotificationChannelDto.EMAIL &&
          resolved.deliverable;
        const content = isReceiptOwner ? clienteContent : baseContent;

        try {
          const result = await this.notificationsService.send(
            {
              channel: resolved.channel,
              recipient: resolved.recipient,
              recipientUserId: userId,
              subject,
              content,
              referenceId,
              referenceType,
              ...(normalizarTipoEvento(event.tipo)
                ? { eventType: normalizarTipoEvento(event.tipo) }
                : {}),
              ...(shouldAttachPdf && pdfAttachment
                ? { attachments: [pdfAttachment] }
                : {}),
              ...(resolved.failureReason
                ? { failureReason: resolved.failureReason }
                : {}),
            },
            event.eventoId,
            isRetryAttempt,
            true,
          );

          lastOutcome = result;
          if (!result.duplicate) {
            allDuplicates = false;
          }

          if (result.success) {
            if (result.duplicate) {
              this.logger.log(
                `Evento ${event.eventoId} (${userId}) ya procesado; se omite el envío duplicado`,
              );
            } else {
              this.logger.log(
                `Evento ${event.eventoId} (${userId}) procesado; notificación ${result.id} enviada`,
              );
            }
          } else if (result.status === 'FAILED' && !result.retryable) {
            hadNonRetryableFailure = true;
            if (result.duplicate) {
              this.logger.warn(
                `Evento ${event.eventoId} (${userId}) ya registrado previamente como FAILED; se omite reprocesamiento`,
              );
            } else {
              this.logger.error(
                `Evento ${event.eventoId} (${userId}): notificación no reintentable registrada como FAILED`,
              );
            }
          } else {
            pendingRetryUsers.push(userId);
          }
        } catch (error) {
          const details =
            error instanceof Error ? error.message : String(error);
          this.logger.error(
            `No se pudo completar la entrega del evento ${event.eventoId} para ${userId}: ${details}`,
            error instanceof Error ? error.stack : undefined,
          );
          unexpectedError = unexpectedError ?? details;
          pendingRetryUsers.push(userId);
        }
      }

      if (pendingRetryUsers.length === 0 && !unexpectedError) {
        this.ackProcessed(
          message,
          lastOutcome
            ? {
                ...lastOutcome,
                success: !hadNonRetryableFailure,
                duplicate: allDuplicates,
              }
            : { id: event.eventoId, status: 'SENT', success: true },
        );
        return;
      }

      await this.retryOrFail(
        message,
        event.eventoId,
        unexpectedError ?? 'proveedor de notificaciones no disponible',
      );
    } catch (error) {
      reportTelemetry('ERROR', 'rabbit.notification.processing_failed');
      const details = error instanceof Error ? error.message : String(error);
      await this.retryOrFail(message, event.eventoId, details);
    }
  }

  private ackProcessed(message: ConsumeMessage, result: NotificationSendResult): void {
    if (result.success) {
      reportTelemetry(
        'INFO',
        result.duplicate ? 'rabbit.notification.duplicate' : 'rabbit.notification.processed',
      );
    } else {
      reportTelemetry('ERROR', 'rabbit.notification.not_retryable');
    }
    if (this.channel) {
      this.channel.ack(message);
      // A delivery disposition, not a logical notification outcome.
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
      await this.publishToDeadLetterExchange(message, {
        'x-failure-reason': reason,
      });
      recordRabbit('malformed');
      this.channel?.ack(message);
    } catch {
      this.requeue(message);
    }
  }

  private resolveRetryQueue(
    routingKey?: string,
    sourceExchange?: string,
  ): { queue: string; deadLetterExchange: string } {
    const useM6Exchange =
      Boolean(this.m6Exchange) &&
      this.m6Exchange !== this.exchange &&
      sourceExchange === this.m6Exchange;
    const queueMap = useM6Exchange ? this.m6RetryQueues : this.retryQueues;
    const targetExchange = useM6Exchange ? this.m6Exchange : this.exchange;

    if (!routingKey) {
      return { queue: this.retryQueue, deadLetterExchange: this.exchange };
    }
    if (queueMap.has(routingKey)) {
      return {
        queue: queueMap.get(routingKey)!,
        deadLetterExchange: targetExchange,
      };
    }
    for (const [pattern, q] of queueMap.entries()) {
      if (pattern.includes('*') || pattern.includes('#')) {
        const regexStr =
          '^' +
          pattern
            .split('.')
            .map((part) => {
              if (part === '*') return '[^.]+';
              if (part === '#') return '.*';
              return part.replace(/[-[\]{}()+?.,\\^$|#\s]/g, '\\$&');
            })
            .join('\\.') +
          '$';
        if (new RegExp(regexStr).test(routingKey)) {
          return { queue: q, deadLetterExchange: targetExchange };
        }
      }
    }
    return { queue: this.retryQueue, deadLetterExchange: this.exchange };
  }

  private async retryOrFail(
    message: ConsumeMessage,
    eventId: string,
    reason: string,
  ): Promise<void> {
    const retryCount = this.getRetryCount(message);
    const nextRetryCount = retryCount + 1;

    try {
      if (retryCount < this.maxRetries) {
        const { queue: baseRetryQueue, deadLetterExchange } =
          this.resolveRetryQueue(
            message.fields.routingKey,
            message.fields.exchange,
          );
        const retryQueue =
          nextRetryCount === 1
            ? baseRetryQueue
            : `${baseRetryQueue}.attempt-${nextRetryCount}`;
        const retryDelayMs = this.getRetryDelayMs(nextRetryCount);
        if (nextRetryCount > 1) {
          await this.assertRetryQueue(
            retryQueue,
            message.fields.routingKey,
            retryDelayMs,
            deadLetterExchange,
          );
        }
        await this.publishToQueue(retryQueue, message, {
          'x-notification-retry-count': nextRetryCount,
        });
        recordRabbit('retry');
        reportTelemetry('WARN', 'rabbit.notification.retry_scheduled');
      } else {
        await this.publishToDeadLetterExchange(message, {
          'x-notification-retry-count': retryCount,
          'x-failure-reason': reason,
        });
        await this.notificationsService.markFailed(eventId, reason);
        recordRabbit('failed');
        reportTelemetry('ERROR', 'rabbit.notification.retries_exhausted');
      }
      this.channel?.ack(message);
    } catch {
      this.requeue(message);
    }
  }

  private async assertRetryQueue(
    queue: string,
    routingKey: string,
    retryDelayMs: number,
    deadLetterExchange: string = this.exchange,
  ): Promise<void> {
    if (!this.channel) {
      throw new Error('El canal RabbitMQ no está disponible.');
    }
    const args: Record<string, unknown> = {
      'x-message-ttl': retryDelayMs,
      'x-dead-letter-exchange': deadLetterExchange,
    };
    if (
      routingKey &&
      !routingKey.includes('*') &&
      !routingKey.includes('#')
    ) {
      args['x-dead-letter-routing-key'] = routingKey;
    }
    await this.channel.assertQueue(queue, {
      durable: true,
      arguments: args,
    });
  }

  private async publishToQueue(
    queue: string,
    message: ConsumeMessage,
    additionalHeaders: Record<string, string | number>,
  ): Promise<void> {
    if (!this.channel) {
      throw new Error('El canal RabbitMQ no está disponible.');
    }
    this.channel.sendToQueue(queue, message.content, {
      persistent: true,
      contentType: message.properties.contentType,
      contentEncoding: message.properties.contentEncoding,
      correlationId: message.properties.correlationId,
      messageId: message.properties.messageId,
      headers: this.getPublishHeaders(message, additionalHeaders),
    });
    await this.channel.waitForConfirms();
  }

  private async publishToDeadLetterExchange(
    message: ConsumeMessage,
    additionalHeaders: Record<string, string | number>,
  ): Promise<void> {
    if (!this.channel) {
      throw new Error('El canal RabbitMQ no está disponible.');
    }
    this.channel.publish(
      this.deadLetterExchange,
      this.failedRoutingKey,
      message.content,
      {
        persistent: true,
        contentType: message.properties.contentType,
        contentEncoding: message.properties.contentEncoding,
        correlationId: message.properties.correlationId,
        messageId: message.properties.messageId,
        headers: this.getPublishHeaders(message, additionalHeaders),
      },
    );
    await this.channel.waitForConfirms();
  }

  private getPublishHeaders(
    message: ConsumeMessage,
    additionalHeaders: Record<string, string | number>,
  ) {
    const { traceparent } = getTraceHeaders();
    return {
      ...message.properties.headers,
      ...additionalHeaders,
      ...(traceparent ? { traceparent } : {}),
    };
  }

  private getRetryDelayMs(retryAttempt: number): number {
    const delayMs = this.retryDelayMs * 2 ** (retryAttempt - 1);
    if (!Number.isSafeInteger(delayMs) || delayMs > MAX_RABBITMQ_TTL_MS) {
      throw new Error(
        'La demora exponencial de reintento excede el TTL máximo permitido por RabbitMQ.',
      );
    }
    return delayMs;
  }

  private getRetryCount(message: ConsumeMessage): number {
    const value = message.properties.headers?.['x-notification-retry-count'];
    return typeof value === 'number' && Number.isInteger(value) && value >= 0
      ? value
      : 0;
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
