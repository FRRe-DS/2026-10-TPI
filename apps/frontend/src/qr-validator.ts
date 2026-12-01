import { authenticatedFetch } from './auth';

export type QrPassStatus = 'VIGENTE' | 'REEMPLAZADO' | 'CONSUMIDO' | 'EXPIRADO';

export type QrVisualStatus =
  | 'VALIDO'
  | 'EXPIRADO'
  | 'REEMPLAZADO'
  | 'YA_CONSUMIDO'
  | 'NO_ENCONTRADO'
  | 'VIAJE_INVALIDO'
  | 'ERROR';

export interface GeneratedQrState {
  qrId: string;
  viajeId: string;
  clienteId: string;
  estado: QrPassStatus;
  token: string;
  expiraEn: string;
  validezSegundos: number;
}

export interface QrValidationResult {
  status: QrVisualStatus;
  httpStatus?: number;
  badgeLabel: string;
  title: string;
  detail: string;
  errorType?: string;
  viajeId?: string;
  usadoEn?: string;
  qrId?: string;
  token?: string;
}

interface RawValidationBody {
  valido?: boolean;
  valid?: boolean;
  qrId?: string;
  viajeId?: string;
  tripId?: string;
  usadoEn?: string;
  verifiedAt?: string;
  token?: string;
  mensaje?: string;
  message?: string;
  type?: string;
  title?: string;
  detail?: string;
}

function extractText(body: RawValidationBody | null): string {
  if (!body) return '';
  return [body.detail, body.message, body.mensaje, body.title]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .join(' ');
}

export function classifyQrValidationResponse(
  httpStatus: number,
  rawBody: unknown,
): QrValidationResult {
  const body =
    rawBody && typeof rawBody === 'object' ? (rawBody as RawValidationBody) : null;
  const errorType = typeof body?.type === 'string' ? body.type : undefined;
  const text = extractText(body);
  const lowerText = text.toLowerCase();

  if (httpStatus >= 200 && httpStatus < 300 && (body?.valido || body?.valid)) {
    return {
      status: 'VALIDO',
      httpStatus,
      badgeLabel: `Válido (${httpStatus} OK)`,
      title: 'QR Válido — Inicio de viaje habilitado',
      detail:
        body?.mensaje ||
        body?.message ||
        'Código QR verificado y consumido de forma atómica.',
      viajeId: body?.viajeId ?? body?.tripId,
      usadoEn: body?.usadoEn ?? body?.verifiedAt,
      qrId: body?.qrId,
      token: body?.token,
    };
  }

  if (httpStatus === 404) {
    return {
      status: 'NO_ENCONTRADO',
      httpStatus,
      badgeLabel: 'No Encontrado (404)',
      title: 'Código QR no encontrado',
      detail:
        body?.detail ||
        body?.message ||
        'El token escaneado no existe o no fue emitido por M8.',
      errorType,
    };
  }

  if (httpStatus === 409) {
    const isReplaced =
      errorType === '/errores/qr-reemplazado' || lowerText.includes('reemplaz');
    if (isReplaced) {
      return {
        status: 'REEMPLAZADO',
        httpStatus,
        badgeLabel: 'Reemplazado (409)',
        title: 'QR Reemplazado',
        detail:
          body?.detail ||
          body?.message ||
          'El código QR fue reemplazado por uno más reciente para este viaje.',
        errorType: errorType ?? '/errores/qr-reemplazado',
      };
    }

    return {
      status: 'YA_CONSUMIDO',
      httpStatus,
      badgeLabel: 'Ya Consumido (409)',
      title: 'QR Ya Consumido',
      detail:
        body?.detail ||
        body?.message ||
        'Este código QR de un solo uso ya fue validado anteriormente.',
      errorType: errorType ?? '/errores/qr-usado',
    };
  }

  if (httpStatus === 422) {
    const isExpired =
      errorType === '/errores/qr-expirado' || lowerText.includes('expir');
    if (isExpired) {
      return {
        status: 'EXPIRADO',
        httpStatus,
        badgeLabel: 'Expirado (422)',
        title: 'QR Expirado',
        detail:
          body?.detail ||
          body?.message ||
          'El tiempo de validez (TTL) del código QR ha caducado.',
        errorType: errorType ?? '/errores/qr-expirado',
      };
    }

    return {
      status: 'VIAJE_INVALIDO',
      httpStatus,
      badgeLabel: 'Viaje No Coincide (422)',
      title: 'El QR no corresponde al viaje indicado',
      detail:
        body?.detail ||
        body?.message ||
        'El token pertenece a un viaje distinto al ingresado por el conductor.',
      errorType: errorType ?? '/errores/qr-viaje-invalido',
    };
  }

  return {
    status: 'ERROR',
    httpStatus,
    badgeLabel: `Error (${httpStatus})`,
    title: body?.title || 'No se pudo validar el código QR',
    detail: text || `El servidor respondió con estado HTTP ${httpStatus}.`,
    errorType,
  };
}

function createQrIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `qr-val-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export async function generateTripQr(
  apiBase: string,
  params: { viajeId: string; clienteId: string; validezSegundos: number },
): Promise<GeneratedQrState> {
  const viajeId = params.viajeId.trim();
  const clienteId = params.clienteId.trim();
  const validezSegundos = Number(params.validezSegundos) || 300;

  const response = await authenticatedFetch(
    apiBase,
    `${apiBase}/viajes/${encodeURIComponent(viajeId)}/qr`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clienteId,
        validezSegundos,
      }),
    },
    'SERVICIO',
  );

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail =
      (data as RawValidationBody)?.detail ||
      (data as RawValidationBody)?.message ||
      `Error HTTP ${response.status} al generar el QR.`;
    throw new Error(detail);
  }

  return {
    qrId: data.qrId || '',
    viajeId: data.viajeId || data.tripId || viajeId,
    clienteId,
    estado: data.estado || 'VIGENTE',
    token: data.token,
    expiraEn: data.expiraEn || data.expiresAt,
    validezSegundos: data.validezSegundos || data.ttlSeconds || validezSegundos,
  };
}

export async function validateDriverQr(
  apiBase: string,
  params: { token: string; viajeId: string },
): Promise<QrValidationResult> {
  const response = await authenticatedFetch(
    apiBase,
    `${apiBase}/qr/validaciones`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': createQrIdempotencyKey(),
      },
      body: JSON.stringify({
        token: params.token.trim(),
        viajeId: params.viajeId.trim(),
      }),
    },
    'SERVICIO',
  );

  const data = await response.json().catch(() => null);
  return classifyQrValidationResponse(response.status, data);
}
