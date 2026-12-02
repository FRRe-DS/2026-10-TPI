import { Module } from '@nestjs/common';
import { SimulatorController } from './simulator.controller';
import { NotificationsModule } from '../notifications/notifications.module';
import { DocumentsModule } from '../documents/documents.module';

/**
 * Atajos de desarrollo (`/api/v1/simulator/*`), fuera del contrato. Completan con datos
 * ficticios lo que no reciben (importe, email, conductor), así que solo se montan si
 * `M8_SIMULATOR_ENABLED=true` y nunca con NODE_ENV=production (ver `isSimulatorEnabled`).
 */
@Module({
  imports: [NotificationsModule, DocumentsModule],
  controllers: [SimulatorController],
})
export class SimulatorModule {}

/** El simulador está apagado salvo que se pida explícitamente, y nunca en producción. */
export function isSimulatorEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NODE_ENV === 'production') return false;
  return env.M8_SIMULATOR_ENABLED?.trim().toLowerCase() === 'true';
}
