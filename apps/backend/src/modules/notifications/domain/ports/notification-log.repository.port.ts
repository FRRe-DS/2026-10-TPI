import { NotificationChannel } from './notification-sender.port';

export type NotificationStatus = 'PENDING' | 'SENT' | 'FAILED';

export interface CreateNotificationLog {
  eventId?: string | null;
  recipientUserId?: string | null;
  channel: NotificationChannel;
  recipient: string;
  subject: string;
  content: string;
  status: NotificationStatus;
  retryCount: number;
  lastError: string | null;
  referenceId?: string;
  referenceType?: string;
  /** TipoEvento del contrato que originó el aviso (vacío en envíos directos). */
  eventType?: string | null;
}

export type UpdateNotificationLog = Pick<
  CreateNotificationLog,
  'status' | 'retryCount' | 'lastError'
> &
  Partial<Pick<CreateNotificationLog, 'channel' | 'recipient'>>;

export interface NotificationLogRecord extends CreateNotificationLog {
  id: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface NotificationLogFilters {
  recipient?: string;
  status?: NotificationStatus;
  channel?: string;
  referenceId?: string;
  eventType?: string;
}

export interface NotificationLogPage {
  items: NotificationLogRecord[];
  total: number;
}

export interface ProcessedEventRecord {
  eventId: string;
  payloadHash: string;
  receivedAt: Date;
}

export abstract class NotificationLogRepositoryPort {
  abstract create(log: CreateNotificationLog): Promise<Pick<NotificationLogRecord, 'id'>>;
  abstract update(
    id: string,
    log: UpdateNotificationLog,
  ): Promise<Pick<NotificationLogRecord, 'id'>>;
  abstract findByEventId(eventId: string): Promise<NotificationLogRecord | null>;
  findByEventAndRecipient?(
    eventId: string,
    recipientUserId: string,
  ): Promise<NotificationLogRecord | null>;
  findAllByEventId?(eventId: string): Promise<NotificationLogRecord[]>;
  findById?(id: string): Promise<NotificationLogRecord | null>;
  abstract findMany(filters?: NotificationLogFilters): Promise<NotificationLogRecord[]>;
  /** Filtra y pagina en la base; devuelve también el total sin paginar. */
  findPage?(
    filters: NotificationLogFilters,
    page: number,
    size: number,
  ): Promise<NotificationLogPage>;
  /** Usuarios destinatarios de avisos de un viaje (referenceType TRIP), sin repetir. */
  findTripParticipants?(tripId: string): Promise<string[]>;
  findProcessedEvent?(eventId: string): Promise<ProcessedEventRecord | null>;
  createProcessedEvent?(
    event: Omit<ProcessedEventRecord, 'receivedAt'> & { receivedAt?: Date },
  ): Promise<ProcessedEventRecord>;
}
