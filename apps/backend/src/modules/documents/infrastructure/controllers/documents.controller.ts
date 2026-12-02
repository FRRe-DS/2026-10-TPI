import {
  Controller,
  Post,
  Body,
  Res,
  Param,
  Get,
  Query,
  Headers,
  Optional,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  UnprocessableEntityException,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiParam,
  ApiQuery,
  ApiHeader,
} from '@nestjs/swagger';
import { DocumentsService } from '../../application/documents.service';
import { QrReplacedException } from '../../domain/exceptions/qr-replaced.exception';
import { ContactDirectoryService } from '../../../notifications/application/contact-directory.service';
import { TripParticipantsService } from '../../../notifications/application/trip-participants.service';
import {
  GenerateQrDto,
  VerifyQrDto,
  ResendReceiptDto,
  ResendReceiptResponseDto,
  RegisterReceiptDto,
  ReceiptResponseDto,
  GenerarQrViajeDto,
  ValidarQrUnificadoDto,
  RegistrarComprobanteUnificadoDto,
  ReenviarComprobanteUnificadoDto,
} from '../../application/dto/documents.dto';

import { isEmail } from 'class-validator';
import { GenerateReceiptPdfUseCase } from '../../application/use-cases/generate-receipt-pdf.use-case';
import { RegisterReceiptUseCase } from '../../application/use-cases/register-receipt.use-case';
import {
  ReceiptMotivo,
  ReceiptRecord,
} from '../../domain/ports/receipt.repository.port';
import {
  isSyntheticEmail,
  isValidIsoCurrency,
  isValidReceiptAmount,
} from '../../application/receipt-policy.util';
import { RedisService } from '../../../../common/redis.service';
import {
  assertResourceOwnership,
  checkIdempotency,
  hasIdentityRole,
  saveIdempotency,
} from '../../../../common/contract-security.util';
import { Response } from 'express';
import * as crypto from 'crypto';
import { AuthenticatedIdentity, CurrentUser, Roles } from '../../../../common/auth';

@ApiTags('Documentos y QR')
@ApiBearerAuth()
@Controller()
export class DocumentsController {
  private readonly idempotencyStore = new Map<string, { hash: string; response: any }>();

  constructor(
    private readonly documentsService: DocumentsService,
    private readonly generateReceiptPdfUseCase: GenerateReceiptPdfUseCase,
    private readonly registerReceiptUseCase: RegisterReceiptUseCase,
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly contactDirectory?: ContactDirectoryService,
    @Optional() private readonly tripParticipants?: TripParticipantsService,
  ) {}

  /**
   * 403 si un CLIENTE (sin rol privilegiado) pide el QR de un viaje que M8 sabe que es de
   * otros usuarios. Si M8 no conoce el viaje, se aplica solo la regla del contrato.
   */
  private async assertTripNotForeign(
    identity: AuthenticatedIdentity | undefined,
    viajeId: string,
  ): Promise<void> {
    if (!identity?.authenticated || !identity.sub || !this.tripParticipants) return;
    const isPrivileged =
      hasIdentityRole(identity, 'OPERADOR') || hasIdentityRole(identity, 'SERVICIO');
    if (isPrivileged || !hasIdentityRole(identity, 'CLIENTE')) return;

    if ((await this.tripParticipants.relation(viajeId, identity.sub)) === 'AJENO') {
      throw new ForbiddenException(
        'Sin permiso: el viaje pertenece a otro usuario; un CLIENTE solo puede generar el QR de sus propios viajes.',
      );
    }
  }

  // ─── QR (Rutas Originales G10) ─────────────────────────────────────────────
  // Rutas internas del panel de operadores, fuera del contrato. No admiten CLIENTE: no
  // verifican que el recurso sea del usuario. Un CLIENTE usa las rutas del contrato
  // (POST /viajes/{viajeId}/qr, GET /comprobantes/{id}/pdf, POST /comprobantes/{id}/reenvios),
  // que sí lo verifican.

  @Post('documents/qr/generate')
  @Roles('SERVICIO', 'OPERADOR')
  @ApiOperation({ summary: 'Generar código QR temporal de un solo uso para inicio de viaje (RF-8.3)' })
  @ApiResponse({ status: 201, description: 'QR generado exitosamente con DataURL y token' })
  @ApiResponse({ status: 400, description: 'Datos de entrada inválidos' })
  async generateQr(@Body() dto: GenerateQrDto) {
    return this.documentsService.generateQr(dto);
  }

  @Post('documents/qr/verify')
  @Roles('SERVICIO', 'OPERADOR')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Validar y consumir el código QR (RF-8.3 / RF-6.4)' })
  @ApiResponse({ status: 200, description: 'Código QR verificado y consumido exitosamente' })
  @ApiResponse({ status: 400, description: 'El código QR no corresponde al viaje especificado' })
  @ApiResponse({ status: 404, description: 'Código QR no encontrado o inválido' })
  @ApiResponse({ status: 409, description: 'Código QR reemplazado por uno más reciente para el mismo viaje' })
  @ApiResponse({ status: 410, description: 'Código QR ya utilizado o expirado (TTL agotado)' })
  async verifyQr(@Body() dto: VerifyQrDto) {
    try {
      return await this.documentsService.verifyQr(dto);
    } catch (error) {
      if (error instanceof QrReplacedException) {
        throw new ConflictException({
          type: error.type,
          title: error.title,
          detail: error.message,
        });
      }
      throw error;
    }
  }

  // ─── Comprobantes (Rutas Originales G10) ────────────────────────────────────

  /**
   * RF-8.4: Registrar comprobante tras viaje finalizado.
   * Persiste los datos del comprobante. Es idempotente: si el tripId ya tiene
   * un comprobante registrado, devuelve el existente sin crear duplicados.
   */
  @Post('documents/receipts')
  @Roles('SERVICIO', 'OPERADOR')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Registrar comprobante de viaje (RF-8.4)',
    description:
      'Persiste los metadatos del comprobante en base de datos. ' +
      'Idempotente: si ya existe un comprobante para el tripId devuelve el existente. ' +
      'El PDF se genera en el momento de la descarga (GET), no aquí.',
  })
  @ApiResponse({
    status: 201,
    description: 'Comprobante registrado o ya existente devuelto',
    type: ReceiptResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Datos de entrada inválidos' })
  async registerReceipt(@Body() dto: RegisterReceiptDto): Promise<ReceiptResponseDto> {
    const record = await this.registerReceiptUseCase.execute({
      tripId: dto.tripId,
      passengerId: dto.passengerId,
      passengerEmail: dto.passengerEmail,
      amount: dto.amount,
      currency: dto.currency ?? 'ARS',
      driverName: dto.driverName,
    });

    return {
      id: record.id,
      receiptCode: record.receiptCode,
      tripId: record.tripId,
      passengerId: record.passengerId,
      passengerEmail: record.passengerEmail,
      amount: record.amount,
      currency: record.currency,
      driverName: record.driverName,
      issuedAt: record.issuedAt.toISOString(),
    };
  }

  /**
   * RF-8.4: Descargar el PDF del comprobante existente.
   * NO crea registros. Regenera el PDF on-demand con los datos guardados,
   * preservando la fecha de emisión original.
   * Devuelve 404 si no existe comprobante para ese tripId o comprobanteId.
   */
  @Get('documents/receipts/:tripId/download')
  @Roles('OPERADOR', 'SERVICIO')
  @ApiOperation({
    summary: 'Descargar comprobante de viaje en PDF (RF-8.4)',
    description:
      'Busca el comprobante guardado para el tripId o comprobanteId, regenera el PDF con los ' +
      'datos originales (fecha de emisión incluida) y lo sirve como descarga. ' +
      'No crea ni modifica registros.',
  })
  @ApiParam({ name: 'tripId', description: 'ID del viaje o comprobanteId', example: 'trip-abc-123' })
  @ApiResponse({ status: 200, description: 'PDF generado y servido como attachment' })
  @ApiResponse({ status: 404, description: 'No existe comprobante registrado para este viaje' })
  async downloadPdf(
    @Param('tripId') tripId: string,
    @Res() res: Response,
  ) {
    const found = await this.resolveReceipt(tripId);

    if (!found) {
      throw new NotFoundException(
        `No existe comprobante registrado para el viaje "${tripId}". ` +
        `Primero registralo vía POST /documents/receipts.`,
      );
    }

    return this.streamReceiptPdf(found, res);
  }

  // ─── Reenvío (RF-8.5 - Ruta Original G10) ──────────────────────────────────

  @Post('documents/receipts/resend')
  @Roles('OPERADOR')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Reenviar comprobante de viaje por email con PDF adjunto (RF-8.5)',
    description:
      'Busca el comprobante registrado para el tripId, regenera el PDF con los ' +
      'datos y fecha originales, y lo envía como archivo adjunto al correo indicado. ' +
      'Devuelve 404 si el comprobante no existe y 502 si falla el envío de correo.',
  })
  @ApiResponse({
    status: 200,
    description: 'Comprobante reenviado con éxito',
    type: ResendReceiptResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Datos de entrada inválidos' })
  @ApiResponse({ status: 404, description: 'Comprobante no encontrado para el tripId indicado' })
  @ApiResponse({ status: 502, description: 'Error al enviar el correo electrónico (falla SMTP)' })
  async resendReceipt(@Body() dto: ResendReceiptDto): Promise<ResendReceiptResponseDto> {
    return this.documentsService.resendReceipt(dto);
  }

  // ─── Rutas Canónicas del Contrato Coordinado Definitivo (G10 + G7) ──────────

  @Post('viajes/:viajeId/qr')
  @Roles('CLIENTE', 'SERVICIO')
  @HttpCode(HttpStatus.CREATED)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Generar el QR de verificación de un viaje (RF-8.3 - Contrato Coordinado)',
    description:
      'Genera un nuevo código QR vigente para el viaje. Si existía un QR previo no consumido, pasa a estado REEMPLAZADO.',
  })
  @ApiParam({ name: 'viajeId', description: 'Identificador del viaje' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Clave de idempotencia (1-255 caracteres)',
  })
  @ApiResponse({ status: 201, description: 'QR generado exitosamente' })
  @ApiResponse({ status: 400, description: 'Datos de entrada inválidos' })
  @ApiResponse({ status: 401, description: 'No autenticado' })
  @ApiResponse({ status: 403, description: 'Sin permiso para generar QR de este cliente' })
  @ApiResponse({ status: 422, description: 'Conflicto de idempotencia o regla de negocio' })
  async generarQrViaje(
    @Param('viajeId') viajeId: string,
    @Body() dto: GenerarQrViajeDto,
    @Headers('idempotency-key') idempotencyKey?: string,
    @CurrentUser() jwtIdentity?: AuthenticatedIdentity,
  ) {

    const passengerId = dto.clienteId ?? dto.passengerId;
    if (!passengerId || !passengerId.trim()) {
      throw new BadRequestException('El campo clienteId (o passengerId) es obligatorio.');
    }

    // Regla del contrato: Un CLIENTE solo puede generarlo para sí mismo (clienteId igual a su sub)
    assertResourceOwnership(jwtIdentity, passengerId, ['CLIENTE']);

    // Y solo para un viaje propio: si M8 ya recibió eventos de este viaje y el cliente no
    // es uno de sus participantes, el viaje es de otro usuario (403). Sin esto, un cliente
    // que conociera el viajeId podría reemplazar e invalidar el QR del verdadero pasajero.
    await this.assertTripNotForeign(jwtIdentity, viajeId);

    const ttlSeconds = dto.validezSegundos ?? dto.ttlSeconds ?? 600;
    const hash = crypto
      .createHash('sha256')
      .update(JSON.stringify({ viajeId, passengerId, ttlSeconds }))
      .digest('hex');

    const cached = await checkIdempotency(
      this.idempotencyStore,
      this.redis,
      'qr-gen',
      idempotencyKey,
      hash,
    );
    if (cached) {
      return cached;
    }

    const result = await this.documentsService.generateQr({
      tripId: viajeId,
      passengerId,
      ttlSeconds,
    });

    const base64Raw = result.qrDataUrl.replace(/^data:image\/png;base64,/, '');

    const response = {
      qrId: result.qrId ?? crypto.randomUUID(),
      viajeId: result.tripId,
      tripId: result.tripId,
      estado: 'VIGENTE',
      token: result.token,
      imagenPng: base64Raw,
      qrDataUrl: result.qrDataUrl,
      expiraEn: result.expiresAt,
      expiresAt: result.expiresAt,
      validezSegundos: result.ttlSeconds,
      ttlSeconds: result.ttlSeconds,
    };

    await saveIdempotency(this.idempotencyStore, this.redis, 'qr-gen', idempotencyKey, hash, response);
    return response;
  }

  @Post('qr/validaciones')
  @Roles('SERVICIO')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Validar y consumir un QR (RF-8.3 / RF-6.4 - Contrato Coordinado)',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'Clave de idempotencia obligatoria (1-255 caracteres; admite la clave determinista de 72 de M6)',
  })
  @ApiResponse({ status: 200, description: 'QR válido y consumido' })
  @ApiResponse({ status: 400, description: 'Datos de entrada inválidos' })
  @ApiResponse({ status: 401, description: 'No autenticado (token ausente, expirado o firma inválida)' })
  @ApiResponse({ status: 403, description: 'Sin permiso (se requiere rol SERVICIO)' })
  @ApiResponse({ status: 404, description: 'El token no existe' })
  @ApiResponse({ status: 409, description: 'El QR ya fue usado o fue reemplazado' })
  @ApiResponse({ status: 422, description: 'El QR expiró o no corresponde al viajeId indicado' })
  async validarQrUnificado(
    @Body() dto: ValidarQrUnificadoDto,
    @Headers('idempotency-key') idempotencyKey?: string,
    @CurrentUser() jwtIdentity?: AuthenticatedIdentity,
  ) {
    const token = typeof dto.token === 'string' ? dto.token.trim() : '';
    const rawTripId = dto.viajeId ?? dto.tripId;
    const tripId = typeof rawTripId === 'string' ? rawTripId.trim() : '';
    if (!token || !tripId) {
      throw new BadRequestException('Los campos token y viajeId son obligatorios.');
    }
    if (token.length > 256) {
      throw new BadRequestException('El campo token no puede superar los 256 caracteres.');
    }

    const hash = crypto
      .createHash('sha256')
      .update(JSON.stringify({ token, tripId }))
      .digest('hex');

    const cached = await checkIdempotency(
      this.idempotencyStore,
      this.redis,
      'qr-val',
      idempotencyKey,
      hash,
      { required: true },
    );
    if (cached) {
      return cached;
    }

    try {
      const result = await this.documentsService.verifyQr({
        token,
        tripId,
      });

      const response = {
        qrId: result.qrId ?? crypto.randomUUID(),
        viajeId: result.tripId,
        tripId: result.tripId,
        usadoEn: result.verifiedAt,
        verifiedAt: result.verifiedAt,
        valido: result.valid,
        valid: result.valid,
        token: result.token,
        mensaje: result.message,
        message: result.message,
      };

      await saveIdempotency(this.idempotencyStore, this.redis, 'qr-val', idempotencyKey, hash, response);
      return response;
    } catch (error) {
      if (error instanceof QrReplacedException) {
        throw new ConflictException({
          type: error.type,
          title: error.title,
          detail: error.message,
        });
      }
      // Mapeo de errores de dominio según contrato coordinado (409 ya usado, 422 expirado o viajeId distinto)
      if (error instanceof GoneException) {
        const msg = error.message || '';
        if (msg.toLowerCase().includes('expirado')) {
          throw new UnprocessableEntityException({
            type: '/errores/qr-expirado',
            title: 'El QR ha expirado',
            detail: msg,
          });
        }
        throw new ConflictException({
          type: '/errores/qr-usado',
          title: 'El QR ya fue usado',
          detail: msg || 'El código QR ya fue utilizado o reemplazado.',
        });
      }
      if (error instanceof BadRequestException) {
        throw new UnprocessableEntityException({
          type: '/errores/qr-viaje-invalido',
          title: 'El QR no corresponde al viaje indicado',
          detail: error.message || 'El código QR no corresponde al viajeId especificado.',
        });
      }
      throw error;
    }
  }

  @Get('comprobantes')
  @Roles('CLIENTE', 'OPERADOR')
  @ApiOperation({
    summary: 'Listar comprobantes (RF-8.4 - Contrato Coordinado)',
  })
  @ApiQuery({ name: 'viajeId', required: false })
  @ApiQuery({ name: 'pagoId', required: false })
  @ApiQuery({ name: 'clienteId', required: false })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'size', required: false })
  async listarComprobantes(
    @Query('viajeId') viajeId?: string,
    @Query('pagoId') pagoId?: string,
    @Query('clienteId') clienteId?: string,
    @Query('page') page?: string,
    @Query('size') size?: string,
    @CurrentUser() jwtIdentity?: AuthenticatedIdentity,
  ) {

    const effectiveClienteId =
      jwtIdentity?.authenticated && !hasIdentityRole(jwtIdentity, 'OPERADOR') && hasIdentityRole(jwtIdentity, 'CLIENTE') && jwtIdentity.sub
        ? jwtIdentity.sub
        : clienteId;

    const pageNum = Math.max(0, Number(page ?? 0) || 0);
    const sizeNum = Math.min(100, Math.max(1, Number(size ?? 20) || 20));
    const records = await this.documentsService.findAllReceipts({
      viajeId,
      pagoId,
      clienteId: effectiveClienteId,
    });
    const totalElementos = records.length;
    const totalPaginas = Math.max(1, Math.ceil(totalElementos / sizeNum));
    const slice = records.slice(pageNum * sizeNum, pageNum * sizeNum + sizeNum);
    const mapped = slice.map((r) => this.toUnifiedComprobante(r));

    return {
      page: pageNum,
      size: sizeNum,
      totalElementos,
      totalPaginas,
      items: mapped,
      elementos: mapped,
    };
  }

  @Post('comprobantes')
  @Roles('SERVICIO', 'OPERADOR')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Registrar metadatos de comprobante síncronamente (RF-8.4)',
  })
  @ApiResponse({ status: 201, description: 'Comprobante registrado o existente devuelto' })
  async registrarComprobanteUnificado(@Body() dto: RegistrarComprobanteUnificadoDto) {
    const tripId = (dto.viajeId ?? dto.tripId)?.trim();
    const passengerId = (dto.clienteId ?? dto.passengerId)?.trim();
    const amount = dto.importe?.monto ?? dto.amount;
    const rawCurrency = dto.importe?.moneda ?? dto.currency;
    const rawEmail = dto.clienteEmail ?? dto.passengerEmail;
    const driverName = dto.conductorNombre ?? dto.driverName;

    if (!tripId || !passengerId || !isValidReceiptAmount(amount)) {
      throw new BadRequestException(
        'Los campos viajeId (o tripId), clienteId (o passengerId) e importe.monto (número finito >= 0) son obligatorios.',
      );
    }

    if (!isValidIsoCurrency(rawCurrency)) {
      throw new BadRequestException(
        'La moneda (importe.moneda o currency) es obligatoria y debe cumplir formato ISO 4217 (ej. ARS, USD).',
      );
    }

    let passengerEmail = '';
    if (rawEmail !== undefined && rawEmail !== null && rawEmail.trim() !== '') {
      const trimmedEmail = rawEmail.trim();
      if (!isEmail(trimmedEmail) || isSyntheticEmail(trimmedEmail)) {
        throw new BadRequestException(
          'El email del cliente debe ser una dirección válida y no sintética.',
        );
      }
      passengerEmail = trimmedEmail;
    }

    let motivo: ReceiptMotivo | undefined;
    if (dto.motivo !== undefined) {
      const normalizedMotivo = dto.motivo.trim().toUpperCase();
      if (
        normalizedMotivo !== 'FINALIZACION_VIAJE' &&
        normalizedMotivo !== 'PAGO' &&
        normalizedMotivo !== 'REINTEGRO'
      ) {
        throw new BadRequestException(
          `Motivo de comprobante inválido: ${dto.motivo}. Valores permitidos: FINALIZACION_VIAJE, PAGO, REINTEGRO.`,
        );
      }
      motivo = normalizedMotivo;
    }

    const record = await this.registerReceiptUseCase.execute({
      tripId,
      ...(dto.pagoId?.trim() ? { paymentId: dto.pagoId.trim() } : {}),
      passengerId,
      passengerEmail,
      amount,
      currency: rawCurrency.trim(),
      driverName,
      ...(motivo ? { motivo } : {}),
    });

    return this.toUnifiedComprobante(record, dto.pagoId, motivo);
  }

  @Get('comprobantes/:comprobanteId')
  @Roles('CLIENTE', 'OPERADOR')
  @ApiOperation({
    summary: 'Consultar un comprobante (RF-8.4 - Contrato Coordinado)',
  })
  @ApiParam({
    name: 'comprobanteId',
    description: 'UUID del comprobante, código REC-2026-XXXXXX o viajeId',
  })
  @ApiResponse({ status: 200, description: 'Comprobante' })
  @ApiResponse({ status: 404, description: 'No encontrado' })
  async obtenerComprobante(
    @Param('comprobanteId') comprobanteId: string,
    @CurrentUser() jwtIdentity?: AuthenticatedIdentity,
  ) {

    const found = await this.resolveReceipt(comprobanteId);
    if (!found) {
      throw new NotFoundException(`Comprobante "${comprobanteId}" no encontrado.`);
    }
    assertResourceOwnership(jwtIdentity, found.passengerId, ['CLIENTE']);
    return this.toUnifiedComprobante(found);
  }

  @Get('comprobantes/:comprobanteId/pdf')
  @Roles('CLIENTE', 'OPERADOR')
  @ApiOperation({
    summary: 'Descargar el PDF del comprobante (RF-8.4 - Contrato Coordinado)',
  })
  @ApiParam({
    name: 'comprobanteId',
    description: 'UUID del comprobante (también admite código REC-2026-XXXXXX o viajeId por compatibilidad)',
  })
  @ApiResponse({ status: 200, description: 'Archivo PDF' })
  @ApiResponse({ status: 404, description: 'No encontrado' })
  async descargarComprobantePdf(
    @Param('comprobanteId') comprobanteId: string,
    @Res() res: Response,
    @CurrentUser() jwtIdentity?: AuthenticatedIdentity,
  ) {

    const found = await this.resolveReceipt(comprobanteId);
    if (!found) {
      throw new NotFoundException(`Comprobante "${comprobanteId}" no encontrado.`);
    }
    assertResourceOwnership(jwtIdentity, found.passengerId, ['CLIENTE']);
    return this.streamReceiptPdf(found, res);
  }

  @Post('comprobantes/:comprobanteId/reenvios')
  @Roles('CLIENTE', 'OPERADOR')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Volver a enviar el comprobante (RF-8.5 - Contrato Coordinado)',
    description:
      'Regenera el PDF del comprobante con sus datos y su fecha de emisión originales y lo envía por ' +
      'correo como adjunto application/pdf (comprobante-<código>.pdf) al contacto registrado del cliente. ' +
      'El destinatario nunca se toma de la solicitud. No crea otro comprobante ni cambia su fecha.',
  })
  @ApiParam({
    name: 'comprobanteId',
    description: 'UUID del comprobante, código REC-2026-XXXXXX o viajeId',
  })
  @ApiResponse({ status: 202, description: 'Reenvío aceptado. El envío es asíncrono.' })
  @ApiResponse({ status: 404, description: 'Comprobante no encontrado' })
  @ApiResponse({ status: 422, description: 'Canal no soportado: el PDF adjunto solo se envía por EMAIL' })
  @ApiResponse({ status: 502, description: 'Falló el envío del correo (no se informa éxito)' })
  async reenviarComprobanteUnificado(
    @Param('comprobanteId') comprobanteId: string,
    @Body() dto: ReenviarComprobanteUnificadoDto,
    @Headers('idempotency-key') idempotencyKey?: string,
    @CurrentUser() jwtIdentity?: AuthenticatedIdentity,
  ) {


    const found = await this.resolveReceipt(comprobanteId);
    if (!found) {
      throw new NotFoundException(`Comprobante "${comprobanteId}" no encontrado.`);
    }

    // Control de acceso ANTES de consultar caché de idempotencia, independientemente de si
    // se resolvió por UUID (comprobanteId), receiptCode o tripId.
    assertResourceOwnership(jwtIdentity, found.passengerId, ['CLIENTE']);

    const canal = (dto?.canal ?? 'EMAIL').toUpperCase();
    const hash = crypto
      .createHash('sha256')
      .update(JSON.stringify({ receiptId: found.id, canal }))
      .digest('hex');

    const cached = await checkIdempotency(
      this.idempotencyStore,
      this.redis,
      'resend',
      idempotencyKey,
      hash,
    );
    if (cached) {
      return cached;
    }

    if (canal !== 'EMAIL') {
      throw new UnprocessableEntityException({
        type: '/errores/canal-no-soportado',
        title: 'Canal no soportado para el reenvío del comprobante',
        detail: `El comprobante PDF solo puede reenviarse por EMAIL (canal recibido: ${canal}).`,
      });
    }

    // "Contacto registrado del cliente": el último que M8 conoce en su agenda (informado por un
    // evento o por el token del propio cliente); si no conoce ninguno, el guardado en el comprobante.
    const agendaEmail = await this.contactDirectory?.findEmail(found.passengerId);
    const registeredEmail = agendaEmail ?? found.passengerEmail;
    if (
      !registeredEmail ||
      !isEmail(registeredEmail) ||
      isSyntheticEmail(registeredEmail)
    ) {
      throw new UnprocessableEntityException({
        type: '/errores/contacto-no-disponible',
        title: 'No existe un email registrado para reenviar el comprobante',
        detail: `El comprobante "${found.receiptCode}" no cuenta con una dirección de email válida del cliente.`,
      });
    }

    // Contrato: el reenvío va SIEMPRE al contacto registrado del cliente, nunca a una
    // dirección indicada en la solicitud.
    const result = await this.documentsService.resendReceipt({
      tripId: found.tripId,
      email: registeredEmail,
    });

    const response = {
      notificacionId: crypto.randomUUID(),
      destinatarioId: found.passengerId,
      canal,
      asunto: `Comprobante de Viaje #${result.receiptCode}`,
      estado: result.success ? 'ENVIADA' : 'FALLIDA',
      intentos: 1,
      referencia: {
        tipo: 'VIAJE',
        id: found.tripId,
      },
      creadoEn: result.timestamp,
      ...(result.success ? { enviadoEn: result.timestamp } : {}),
      exito: result.success,
      success: result.success,
      comprobanteId: found.id,
      codigoComprobante: result.receiptCode,
      receiptCode: result.receiptCode,
      viajeId: result.tripId,
      tripId: result.tripId,
      destinatario: result.sentTo,
      sentTo: result.sentTo,
      reenviadoEn: result.timestamp,
      timestamp: result.timestamp,
    };

    await saveIdempotency(this.idempotencyStore, this.redis, 'resend', idempotencyKey, hash, response);
    return response;
  }

  /**
   * Resuelve un comprobante priorizando `comprobanteId` (UUID del contrato oficial) y
   * admitiendo `receiptCode` o `tripId` por compatibilidad con flujos vigentes.
   */
  private async resolveReceipt(idOrTripId: string): Promise<ReceiptRecord | null> {
    if (this.documentsService.findReceiptByIdOrTripId) {
      const found = await this.documentsService.findReceiptByIdOrTripId(idOrTripId);
      if (found) {
        return found;
      }
    }
    return this.documentsService.findReceiptByTripId(idOrTripId);
  }

  private async streamReceiptPdf(found: ReceiptRecord, res: Response): Promise<void> {
    const pdfBytes = await this.generateReceiptPdfUseCase.execute({
      tripId: found.tripId,
      passengerEmail: found.passengerEmail,
      ...(!found.passengerEmail && found.passengerId
        ? { passengerId: found.passengerId }
        : {}),
      amount: found.amount,
      currency: found.currency,
      driverName: found.driverName,
      issuedAt: found.issuedAt,
    });

    const pdfBuffer = Buffer.from(pdfBytes);

    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="comprobante-${encodeURIComponent(found.receiptCode)}.pdf"`,
      'Content-Length': pdfBuffer.length,
    });

    res.end(pdfBuffer);
  }

  private toUnifiedComprobante(
    record: ReceiptRecord,
    pagoId?: string,
    motivo?: string,
  ) {
    const issuedIso = record.issuedAt.toISOString();
    const effectivePagoId = pagoId ?? record.paymentId;
    const effectiveMotivo = motivo ?? record.motivo ?? 'FINALIZACION_VIAJE';
    return {
      comprobanteId: record.id,
      id: record.id,
      codigoComprobante: record.receiptCode,
      receiptCode: record.receiptCode,
      viajeId: record.tripId,
      tripId: record.tripId,
      ...(effectivePagoId ? { pagoId: effectivePagoId } : {}),
      clienteId: record.passengerId,
      passengerId: record.passengerId,
      ...(record.passengerEmail
        ? {
            clienteEmail: record.passengerEmail,
            passengerEmail: record.passengerEmail,
          }
        : {}),
      ...(record.driverName
        ? { conductorNombre: record.driverName, driverName: record.driverName }
        : {}),
      motivo: effectiveMotivo,
      estado: 'GENERADO',
      importe: {
        monto: record.amount,
        moneda: record.currency,
      },
      amount: record.amount,
      currency: record.currency,
      emitidoEn: issuedIso,
      issuedAt: issuedIso,
      urlPdf: `/api/v1/comprobantes/${encodeURIComponent(record.id)}/pdf`,
      creadoEn: issuedIso,
    };
  }
}
