import { Injectable, Logger, Optional } from '@nestjs/common';
import { NotificationLogRepositoryPort } from '../domain/ports/notification-log.repository.port';

/** Relación de un usuario con un viaje, según lo que M8 ya sabe de ese viaje. */
export type TripRelation = 'PARTICIPA' | 'AJENO' | 'DESCONOCIDO';

/**
 * Participantes de un viaje según los avisos que M8 ya emitió para él (RF-8.1).
 *
 * M8 no consulta a M6: si recibió eventos del viaje, sus destinatarios (cliente y
 * conductor) quedaron en NotificationLog con `referenceId = viajeId`. Con eso puede
 * impedir que un CLIENTE genere el QR de un viaje ajeno (contrato: un CLIENTE solo
 * accede a sus propios recursos; si es de otro usuario, 403).
 *
 * Si M8 todavía no recibió ningún evento del viaje, la relación es DESCONOCIDO y se
 * mantiene la regla del contrato (`clienteId` igual al `sub`). Ante un error de base
 * también se devuelve DESCONOCIDO: esta verificación nunca rompe la generación del QR.
 */
@Injectable()
export class TripParticipantsService {
  private readonly logger = new Logger(TripParticipantsService.name);

  constructor(@Optional() private readonly repository?: NotificationLogRepositoryPort) {}

  async relation(tripId: string, userId: string): Promise<TripRelation> {
    if (!this.repository?.findTripParticipants || !tripId?.trim() || !userId?.trim()) {
      return 'DESCONOCIDO';
    }
    try {
      const participants = await this.repository.findTripParticipants(tripId.trim());
      if (participants.length === 0) return 'DESCONOCIDO';
      return participants.includes(userId.trim()) ? 'PARTICIPA' : 'AJENO';
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(`No se pudieron consultar los participantes del viaje: ${reason}`);
      return 'DESCONOCIDO';
    }
  }
}
