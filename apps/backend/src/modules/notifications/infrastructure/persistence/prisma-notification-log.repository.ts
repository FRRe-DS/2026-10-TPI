import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../../common/prisma.service';
import {
  CreateNotificationLog,
  NotificationLogFilters,
  NotificationLogPage,
  NotificationLogRecord,
  NotificationLogRepositoryPort,
  ProcessedEventRecord,
  UpdateNotificationLog,
} from '../../domain/ports/notification-log.repository.port';

@Injectable()
export class PrismaNotificationLogRepository extends NotificationLogRepositoryPort {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async create(log: CreateNotificationLog): Promise<Pick<NotificationLogRecord, 'id'>> {
    return this.prisma.notificationLog.create({
      data: {
        ...(log.eventId ? { eventId: log.eventId } : {}),
        ...(log.recipientUserId ? { recipientUserId: log.recipientUserId } : {}),
        channel: log.channel as any,
        recipient: log.recipient,
        subject: log.subject,
        content: log.content,
        status: log.status as any,
        retryCount: log.retryCount,
        lastError: log.lastError,
        referenceId: log.referenceId,
        referenceType: log.referenceType,
        ...(log.eventType ? { eventType: log.eventType } : {}),
      },
    });
  }

  async update(
    id: string,
    log: UpdateNotificationLog,
  ): Promise<Pick<NotificationLogRecord, 'id'>> {
    return this.prisma.notificationLog.update({
      where: { id },
      data: {
        status: log.status as any,
        retryCount: log.retryCount,
        lastError: log.lastError,
        ...(log.channel ? { channel: log.channel as any } : {}),
        ...(log.recipient ? { recipient: log.recipient } : {}),
      },
    });
  }

  async findByEventId(eventId: string): Promise<NotificationLogRecord | null> {
    return this.prisma.notificationLog.findFirst({
      where: { eventId },
      orderBy: { createdAt: 'asc' },
    }) as any;
  }

  async findByEventAndRecipient(
    eventId: string,
    recipientUserId: string,
  ): Promise<NotificationLogRecord | null> {
    return this.prisma.notificationLog.findUnique({
      where: {
        eventId_recipientUserId: {
          eventId,
          recipientUserId,
        },
      },
    }) as any;
  }

  async findAllByEventId(eventId: string): Promise<NotificationLogRecord[]> {
    return this.prisma.notificationLog.findMany({
      where: { eventId },
      orderBy: { createdAt: 'asc' },
    }) as any;
  }

  async findById(id: string): Promise<NotificationLogRecord | null> {
    return this.prisma.notificationLog.findUnique({
      where: { id },
    }) as any;
  }

  async findMany(filters: NotificationLogFilters = {}): Promise<NotificationLogRecord[]> {
    return this.prisma.notificationLog.findMany({
      where: this.buildWhere(filters),
      orderBy: { createdAt: 'desc' },
      take: 50,
    }) as any;
  }

  async findPage(
    filters: NotificationLogFilters,
    page: number,
    size: number,
  ): Promise<NotificationLogPage> {
    const where = this.buildWhere(filters);
    const [items, total] = await this.prisma.$transaction([
      this.prisma.notificationLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: page * size,
        take: size,
      }),
      this.prisma.notificationLog.count({ where }),
    ]);
    return { items: items as any, total };
  }

  async findTripParticipants(tripId: string): Promise<string[]> {
    const rows = await this.prisma.notificationLog.findMany({
      where: { referenceId: tripId, referenceType: 'TRIP', recipientUserId: { not: null } },
      select: { recipientUserId: true },
      distinct: ['recipientUserId'],
    });
    return rows
      .map((row) => row.recipientUserId)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  }

  private buildWhere(filters: NotificationLogFilters) {
    return {
      ...(filters.recipient
        ? {
            OR: [
              { recipientUserId: filters.recipient },
              { recipient: { contains: filters.recipient } },
            ],
          }
        : {}),
      ...(filters.status ? { status: filters.status as any } : {}),
      ...(filters.channel ? { channel: filters.channel as any } : {}),
      ...(filters.referenceId ? { referenceId: filters.referenceId } : {}),
      ...(filters.eventType ? { eventType: filters.eventType } : {}),
    };
  }

  async findProcessedEvent(eventId: string): Promise<ProcessedEventRecord | null> {
    if (!this.prisma?.processedEvent) {
      return null;
    }
    return this.prisma.processedEvent.findUnique({
      where: { eventId },
    });
  }

  async createProcessedEvent(
    event: Omit<ProcessedEventRecord, 'receivedAt'> & { receivedAt?: Date },
  ): Promise<ProcessedEventRecord> {
    if (!this.prisma?.processedEvent) {
      return {
        eventId: event.eventId,
        payloadHash: event.payloadHash,
        receivedAt: event.receivedAt ?? new Date(),
      };
    }
    return this.prisma.processedEvent.create({
      data: {
        eventId: event.eventId,
        payloadHash: event.payloadHash,
        ...(event.receivedAt ? { receivedAt: event.receivedAt } : {}),
      },
    });
  }
}
