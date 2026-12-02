import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { HealthController } from './modules/health/health.controller';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { DocumentsModule } from './modules/documents/documents.module';
import { SupportModule } from './modules/support/support.module';
import { EventsModule } from './modules/events/events.module';
import { SimulatorModule, isSimulatorEnabled } from './modules/simulator/simulator.module';
import { CommonModule } from './common/common.module';
import { TelemetryLifecycle } from './observability/telemetry-lifecycle';
import { JwtAuthGuard, RolesGuard } from './common/auth';

@Module({
  imports: [
    CommonModule,
    NotificationsModule,
    DocumentsModule,
    SupportModule,
    EventsModule,
    // Atajos de desarrollo con datos ficticios: solo si M8_SIMULATOR_ENABLED=true.
    ...(isSimulatorEnabled() ? [SimulatorModule] : []),
  ],
  controllers: [HealthController],
  providers: [
    TelemetryLifecycle,
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
