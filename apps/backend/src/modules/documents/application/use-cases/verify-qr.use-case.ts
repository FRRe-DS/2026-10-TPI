import {
  Injectable,
  Inject,
  Logger,
  NotFoundException,
  GoneException,
  BadRequestException,
} from '@nestjs/common';
import { VerifyQrDto } from '../dto/documents.dto';
import {
  QrTokenRepositoryPort,
  QR_TOKEN_REPOSITORY_PORT,
} from '../../domain/ports/qr-token.repository.port';
import { QrReplacedException } from '../../domain/exceptions/qr-replaced.exception';
import { CachedQrPayload } from '../types/qr-cache.types';
import { RedisService } from '../../../../common/redis.service';
import { maskQrToken } from '../../../../common/privacy-masking.util';

export interface VerifyQrResult {
  /** Identificador persistido del QR (`qrId` del contrato). */
  qrId?: string;
  valid: boolean;
  tripId: string;
  token: string;
  verifiedAt: string;
  message: string;
}

/**
 * Caso de uso: Validar y consumir código QR de un solo uso (RF-8.3, RF-6.4, RNF-08)
 *
 * Reglas de negocio:
 * 1. Token o tripId faltantes => 400 Bad Request.
 * 2. Token inexistente en persistencia y caché => 404 Not Found.
 * 3. Token no correspondiente al viaje indicado => 400 Bad Request.
 * 4. Token ya consumido previamente o expirado => 410 Gone.
 * 5. Consumo atómico (RNF-08):
 *    Se ejecuta markAsUsed condicionalmente sobre la persistencia. Si dos solicitudes
 *    concurrentes intentan validar el mismo token simultáneamente, el motor garantiza
 *    que solo una consiga count > 0; la perdedora recibe false y lanza 410 Gone.
 * 6. Se elimina la clave en Redis con getDel para invalidar la caché inmediatamente.
 */
@Injectable()
export class VerifyQrUseCase {
  private readonly logger = new Logger(VerifyQrUseCase.name);

  constructor(
    @Inject(QR_TOKEN_REPOSITORY_PORT)
    private readonly qrTokenRepo: QrTokenRepositoryPort,
    private readonly redis: RedisService,
  ) {}

  async execute(dto: VerifyQrDto): Promise<VerifyQrResult> {
    const token = dto.token?.trim();
    const tripId = dto.tripId?.trim();

    if (!token || !tripId) {
      throw new BadRequestException('Token y tripId son obligatorios.');
    }

    // 1. Consultar persistencia y estado en Redis
    const tokenRecord = await this.qrTokenRepo.findByToken(token);
    const cached = await this.redis.get(`qr:${token}`);
    let cachedData: CachedQrPayload | null = null;
    if (cached) {
      try {
        cachedData = JSON.parse(cached) as CachedQrPayload;
      } catch {
        // Ignorar error de parsing en caché corrupta
      }
    }

    // Si no existe en ninguna fuente => 404 Not Found
    if (!tokenRecord && !cachedData) {
      throw new NotFoundException('Código QR no encontrado o inválido.');
    }

    // 2. Validar pertenencia del viaje (fail-closed)
    const expectedTripId = tokenRecord?.tripId ?? cachedData?.tripId;
    if (!expectedTripId || expectedTripId !== tripId) {
      throw new BadRequestException('El código QR no corresponde a este viaje.');
    }

    // 3. Validar estado de uso previo (USADO tiene precedencia sobre REEMPLAZADO)
    const wasAlreadyUsed = Boolean(tokenRecord?.isUsed || cachedData?.isUsed);
    if (wasAlreadyUsed) {
      throw new GoneException(
        'El código QR ya fue utilizado anteriormente (código de un solo uso consumido).',
      );
    }

    // 4. Validar estado REEMPLAZADO (persistencia durable + caché Redis)
    let isReplaced = Boolean(tokenRecord?.replacedAt) || cachedData?.estado === 'REEMPLAZADO';
    const activeTokenKey = `trip:${tripId}:active_token`;
    if (!isReplaced) {
      const activeTokenRaw = await this.redis.get(activeTokenKey);
      const activeToken = activeTokenRaw?.trim();
      if (activeToken && activeToken !== token) {
        isReplaced = true;
      }
    }

    if (isReplaced) {
      throw new QrReplacedException();
    }

    // 5. Validar expiración (TTL)
    const expiresAt = tokenRecord
      ? new Date(tokenRecord.expiresAt)
      : new Date(cachedData!.expiresAt);

    if (new Date() > expiresAt) {
      throw new GoneException('El código QR ha expirado (tiempo de validez agotado).');
    }

    // 6. Consumo atómico contra condiciones de carrera (RNF-08)
    const usedAt = new Date();
    const consumed = await this.qrTokenRepo.markAsUsed(token, usedAt);

    if (!consumed) {
      const latest = await this.qrTokenRepo.findByToken(token);
      if (latest?.replacedAt) {
        throw new QrReplacedException();
      }
      throw new GoneException(
        'El código QR ya fue utilizado anteriormente (código de un solo uso consumido).',
      );
    }

    // 7. Eliminar claves activas de Redis de forma atómica (compare-and-delete en active_token)
    await this.redis.getDel(`qr:${token}`);
    if (typeof this.redis.compareAndDel === 'function') {
      await this.redis.compareAndDel(activeTokenKey, token);
    } else {
      const currentActive = await this.redis.get(activeTokenKey);
      if (currentActive?.trim() === token) {
        await this.redis.del(activeTokenKey);
      }
    }

    this.logger.log(`QR verificado y consumido exitosamente (token=${maskQrToken(token)})`);

    return {
      qrId: tokenRecord?.id,
      valid: true,
      tripId,
      token,
      verifiedAt: usedAt.toISOString(),
      message: 'Código QR verificado exitosamente. Inicio de viaje habilitado.',
    };
  }
}
