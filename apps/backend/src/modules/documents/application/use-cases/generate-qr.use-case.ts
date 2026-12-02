import { Injectable, Inject, Logger } from '@nestjs/common';
import { recordQr, reportTelemetry, traceOperation } from '../../../../observability/telemetry';
import { GenerateQrDto } from '../dto/documents.dto';
import {
  QrTokenRecord,
  QrTokenRepositoryPort,
  QR_TOKEN_REPOSITORY_PORT,
} from '../../domain/ports/qr-token.repository.port';
import { CachedQrPayload } from '../types/qr-cache.types';
import { assertOpaqueQrPayload } from '../../domain/qr-payload-privacy';
import { RedisService } from '../../../../common/redis.service';
import * as QRCode from 'qrcode';
import * as crypto from 'crypto';

export interface GenerateQrResult {
  /** Identificador persistido del QR (`qrId` del contrato). */
  qrId: string;
  token: string;
  tripId: string;
  qrDataUrl: string;
  expiresAt: string;
  ttlSeconds: number;
}

/**
 * Caso de uso: Generar código QR temporal de un solo uso para inicio de viaje (RF-8.3)
 *
 * Flujo:
 * 1. Calcula TTL (por defecto 300 segundos).
 * 2. Genera token criptográfico opaco (formato qr_<hex>, sin datos del viaje ni del usuario).
 * 3. Valida invariante de privacidad RNF-19 mediante assertOpaqueQrPayload.
 * 4. Almacena en Redis con TTL para consulta rápida y expiración automática.
 * 5. Persiste en el repositorio de tokens (Prisma / PostgreSQL / Supabase) para trazabilidad.
 * 6. Genera la imagen QR en formato base64 (DataURL) con nivel de corrección alto ('H').
 */
@Injectable()
export class GenerateQrUseCase {
  private readonly logger = new Logger(GenerateQrUseCase.name);

  constructor(
    @Inject(QR_TOKEN_REPOSITORY_PORT)
    private readonly qrTokenRepo: QrTokenRepositoryPort,
    private readonly redis: RedisService,
  ) {}

  async execute(dto: GenerateQrDto): Promise<GenerateQrResult> {
    return traceOperation('m8.qr.generate', async () => {
      let stage: 'prepare' | 'cache' | 'persistence' | 'rendering' = 'prepare';
      try {
        const result = await this.generate(dto, (nextStage) => { stage = nextStage; });
        recordQr('generated');
        return result;
      } catch (error) {
        recordQr('failed');
        reportTelemetry('ERROR', `qr.${stage}.failed`);
        throw error;
      }
    });
  }

  private async generate(
    dto: GenerateQrDto,
    stage: (value: 'cache' | 'persistence' | 'rendering') => void,
  ): Promise<GenerateQrResult> {
    const ttl = dto.ttlSeconds || 300;
    const randomHex = crypto.randomBytes(24).toString('hex');
    const token = `qr_${randomHex}`;
    assertOpaqueQrPayload(token, [dto.passengerId, dto.tripId]);
    const expiresAt = new Date(Date.now() + ttl * 1000);

    const payloadObj: CachedQrPayload = {
      token,
      tripId: dto.tripId,
      passengerId: dto.passengerId,
      expiresAt: expiresAt.toISOString(),
      isUsed: false,
      estado: 'VIGENTE',
    };
    const payload = JSON.stringify(payloadObj);

    stage('rendering');
    // 1. Renderizar código QR en base64 (DataURL) antes de mutar persistencia o caché
    const qrDataUrl = await QRCode.toDataURL(token, {
      errorCorrectionLevel: 'H',
      margin: 2,
      scale: 8,
    });

    stage('persistence');
    // 2. Persistir nuevo token y marcar atómicamente tokens activos previos como reemplazados
    let replacedTokens: QrTokenRecord[] = [];
    let qrId: string | undefined;
    if (typeof this.qrTokenRepo.saveAndReplacePrevious === 'function') {
      const saved = await this.qrTokenRepo.saveAndReplacePrevious({
        token,
        tripId: dto.tripId,
        passengerId: dto.passengerId,
        expiresAt,
        isUsed: false,
      });
      replacedTokens = saved.replacedTokens;
      qrId = saved.record?.id;
    } else {
      const saved = await this.qrTokenRepo.save({
        token,
        tripId: dto.tripId,
        passengerId: dto.passengerId,
        expiresAt,
        isUsed: false,
      });
      qrId = saved?.id;
    }

    stage('cache');
    // 3. Invalidar en Redis los tokens previos preservando su TTL remanente y registrar el nuevo activo
    await this.syncReplacementInRedis(dto.tripId, token, payload, ttl, replacedTokens);

    this.logger.log('QR generado');

    return {
      qrId: qrId ?? crypto.randomUUID(),
      token,
      tripId: dto.tripId,
      qrDataUrl,
      expiresAt: expiresAt.toISOString(),
      ttlSeconds: ttl,
    };
  }

  private async syncReplacementInRedis(
    tripId: string,
    newToken: string,
    newPayload: string,
    newTtl: number,
    replacedTokens: QrTokenRecord[],
  ): Promise<void> {
    const activeTokenKey = `trip:${tripId}:active_token`;
    const nowMs = Date.now();
    const handledTokens = new Set<string>();

    for (const prev of replacedTokens) {
      if (prev.token === newToken || prev.isUsed) {
        continue;
      }
      handledTokens.add(prev.token);
      const remainingTtl = Math.ceil((new Date(prev.expiresAt).getTime() - nowMs) / 1000);
      if (remainingTtl <= 0) {
        continue;
      }
      const replacedPayload: CachedQrPayload = {
        token: prev.token,
        tripId: prev.tripId,
        passengerId: prev.passengerId,
        expiresAt: new Date(prev.expiresAt).toISOString(),
        isUsed: false,
        estado: 'REEMPLAZADO',
      };
      await this.redis.set(
        `qr:${prev.token}`,
        JSON.stringify(replacedPayload),
        remainingTtl,
      );
    }

    const previousActiveRaw = await this.redis.get(activeTokenKey);
    const previousActiveToken = previousActiveRaw?.trim();
    if (
      previousActiveToken &&
      previousActiveToken !== newToken &&
      !handledTokens.has(previousActiveToken)
    ) {
      const previousRaw = await this.redis.get(`qr:${previousActiveToken}`);
      if (previousRaw) {
        try {
          const parsed = JSON.parse(previousRaw) as CachedQrPayload;
          if (!parsed.isUsed && parsed.expiresAt) {
            const remainingTtl = Math.ceil((new Date(parsed.expiresAt).getTime() - nowMs) / 1000);
            if (remainingTtl > 0) {
              const replacedPayload: CachedQrPayload = {
                ...parsed,
                estado: 'REEMPLAZADO',
              };
              await this.redis.set(
                `qr:${previousActiveToken}`,
                JSON.stringify(replacedPayload),
                remainingTtl,
              );
            }
          }
        } catch {
          // Ignorar entrada de caché corrupta sin fabricar un TTL/expiresAt falso
        }
      }
    }

    await this.redis.set(`qr:${newToken}`, newPayload, newTtl);
    await this.redis.set(activeTokenKey, newToken, newTtl);
  }
}
