import { forwardRef, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { NotificationsController } from './infrastructure/controllers/notifications.controller';
import { NotificationsService } from './application/notifications.service';
import { PrismaService } from '../../common/prisma.service';
import { SendNotificationUseCase } from './application/use-cases/send-notification.use-case';
import { NotificationSenderPort } from './domain/ports/notification-sender.port';
import { NotificationLogRepositoryPort } from './domain/ports/notification-log.repository.port';
import { NodemailerEmailAdapter } from './infrastructure/adapters/nodemailer-email.adapter';
import { PrismaNotificationLogRepository } from './infrastructure/persistence/prisma-notification-log.repository';
import { DocumentsModule } from '../documents/documents.module';
import { ContactDirectoryService } from './application/contact-directory.service';
import { ContactDirectoryPort } from './domain/ports/contact-directory.port';
import { PrismaContactDirectoryRepository } from './infrastructure/persistence/prisma-contact-directory.repository';
import { ContactCaptureInterceptor } from './infrastructure/interceptors/contact-capture.interceptor';

@Module({
  imports: [forwardRef(() => DocumentsModule)],
  controllers: [NotificationsController],
  providers: [
    NotificationsService,
    SendNotificationUseCase,
    PrismaService,
    { provide: NotificationSenderPort, useClass: NodemailerEmailAdapter },
    { provide: NotificationLogRepositoryPort, useClass: PrismaNotificationLogRepository },
    ContactDirectoryService,
    { provide: ContactDirectoryPort, useClass: PrismaContactDirectoryRepository },
    { provide: APP_INTERCEPTOR, useClass: ContactCaptureInterceptor },
  ],
  exports: [NotificationsService, SendNotificationUseCase, ContactDirectoryService],
})
export class NotificationsModule {}
