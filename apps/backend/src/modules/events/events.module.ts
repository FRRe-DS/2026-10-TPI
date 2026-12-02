import { Module } from '@nestjs/common';
import { EventsController } from './events.controller';
import { NotificationsModule } from '../notifications/notifications.module';
import { DocumentsModule } from '../documents/documents.module';

/**
 * Entrada oficial de hitos de otros módulos (contrato M8): `POST /api/v1/eventos`.
 * M5, M6, M7 y M9 la usan con su cuenta de servicio. Siempre está activa.
 */
@Module({
  imports: [NotificationsModule, DocumentsModule],
  controllers: [EventsController],
})
export class EventsModule {}
