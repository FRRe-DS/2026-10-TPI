import { authenticatedFetch } from './auth';

/** Estados del pase QR alineados con el enum oficial `Qr.estado` del contrato OpenAPI. */
export type QrPassStatus = 'VIGENTE' | 'REEMPLAZADO' | 'USADO' | 'EXPIRADO';

export type QrVisualStatus =
  | 'VALIDO'
  | 'EXPIRADO'
  | 'REEMPLAZADO'
  | 'YA_USADO'
  | 'NO_ENCONTRADO'
  | 'VIAJE_INVALIDO'
  | 'NO_AUTENTICADO'
  | 'SIN_PERMISO'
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

/** Rango de validez admitido por el contrato (`validezSegundos`: entero 30..3600). */
export const QR_TTL_MIN_SECONDS = 30;
export const QR_TTL_MAX_SECONDS = 3600;
/** Longitud máxima del token admitida por `POST /qr/validaciones`. */
export const QR_TOKEN_MAX_LENGTH = 256;
/** Timeout de red para no bloquear la UI indefinidamente (RNF-13). */
export const QR_REQUEST_TIMEOUT_MS = 8000;

const QR_ERROR_TYPES = {
  usado: '/errores/qr-usado',
  reemplazado: '/errores/qr-reemplazado',
  expirado: '/errores/qr-expirado',
  viajeInvalido: '/errores/qr-viaje-invalido',
} as const;

function extractText(body: RawValidationBody | null): string {
  if (!body) return '';
  return [body.detail, body.message, body.mensaje, body.title]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .join(' ');
}

function firstText(body: RawValidationBody | null, fallback: string): string {
  return body?.detail || body?.message || body?.mensaje || fallback;
}

/**
 * Devuelve el `type` RFC 9457 sólo cuando es específico. `about:blank` o la
 * ausencia de `type` habilitan la heurística por texto como último recurso.
 */
function specificErrorType(body: RawValidationBody | null): string | undefined {
  const type = typeof body?.type === 'string' ? body.type.trim() : '';
  return type && type !== 'about:blank' ? type : undefined;
}

function isSuccessfulValidation(body: RawValidationBody | null): boolean {
  if (!body) return false;
  if (body.valido === false || body.valid === false) return false;
  return (
    body.valido === true ||
    body.valid === true ||
    Boolean(body.usadoEn || body.qrId)
  );
}

export function classifyQrValidationResponse(
  httpStatus: number,
  rawBody: unknown,
): QrValidationResult {
  const body =
    rawBody && typeof rawBody === 'object' ? (rawBody as RawValidationBody) : null;
  const errorType = specificErrorType(body);
  const text = extractText(body);
  const lowerText = text.toLowerCase();

  if (httpStatus >= 200 && httpStatus < 300 && isSuccessfulValidation(body)) {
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

  if (httpStatus === 401) {
    return {
      status: 'NO_AUTENTICADO',
      httpStatus,
      badgeLabel: 'No Autenticado (401)',
      title: 'Falta un JWT válido',
      detail: firstText(
        body,
        'El backend rechazó la solicitud: el token Bearer falta, expiró o tiene firma inválida.',
      ),
      errorType,
    };
  }

  if (httpStatus === 403) {
    return {
      status: 'SIN_PERMISO',
      httpStatus,
      badgeLabel: 'Sin Permiso (403)',
      title: 'Rol insuficiente para validar QR',
      detail: firstText(body, 'La validación de QR exige un JWT con rol SERVICIO.'),
      errorType,
    };
  }

  if (httpStatus === 404) {
    return {
      status: 'NO_ENCONTRADO',
      httpStatus,
      badgeLabel: 'No Encontrado (404)',
      title: 'Código QR no encontrado',
      detail: firstText(body, 'El token escaneado no existe o no fue emitido por M8.'),
      errorType,
    };
  }

  if (httpStatus === 409) {
    // El `type` exacto manda: el detalle de `qr-usado` puede mencionar "reemplazado".
    const isReplaced = errorType
      ? errorType === QR_ERROR_TYPES.reemplazado
      : lowerText.includes('reemplaz') && !lowerText.includes('utiliz') && !lowerText.includes('usad');
    if (isReplaced) {
      return {
        status: 'REEMPLAZADO',
        httpStatus,
        badgeLabel: 'Reemplazado (409)',
        title: 'QR Reemplazado',
        detail: firstText(body, 'El código QR fue reemplazado por uno más reciente para este viaje.'),
        errorType: errorType ?? QR_ERROR_TYPES.reemplazado,
      };
    }

    if (!errorType || errorType === QR_ERROR_TYPES.usado) {
      return {
        status: 'YA_USADO',
        httpStatus,
        badgeLabel: 'Ya Usado (409)',
        title: 'QR Ya Usado',
        detail: firstText(body, 'Este código QR de un solo uso ya fue validado anteriormente.'),
        errorType: errorType ?? QR_ERROR_TYPES.usado,
      };
    }
  }

  if (httpStatus === 422) {
    const isExpired = errorType
      ? errorType === QR_ERROR_TYPES.expirado
      : lowerText.includes('expir');
    if (isExpired) {
      return {
        status: 'EXPIRADO',
        httpStatus,
        badgeLabel: 'Expirado (422)',
        title: 'QR Expirado',
        detail: firstText(body, 'El tiempo de validez (TTL) del código QR ha caducado.'),
        errorType: errorType ?? QR_ERROR_TYPES.expirado,
      };
    }

    const isWrongTrip = errorType
      ? errorType === QR_ERROR_TYPES.viajeInvalido
      : lowerText.includes('viaje');
    if (isWrongTrip) {
      return {
        status: 'VIAJE_INVALIDO',
        httpStatus,
        badgeLabel: 'Viaje No Coincide (422)',
        title: 'El QR no corresponde al viaje indicado',
        detail: firstText(body, 'El token pertenece a un viaje distinto al ingresado por el conductor.'),
        errorType: errorType ?? QR_ERROR_TYPES.viajeInvalido,
      };
    }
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

export const MAX_QR_HISTORY = 6;

/**
 * Agrega un QR al historial de la sesión sin duplicar tokens (las keys de React
 * dependen de él) y marca como REEMPLAZADO el QR vigente previo del mismo viaje.
 */
export function mergeQrHistory(history: GeneratedQrState[], issued: GeneratedQrState): GeneratedQrState[] {
  const rest = history
    .filter((item) => item.token !== issued.token)
    .map((item) =>
      item.viajeId === issued.viajeId && item.estado === 'VIGENTE'
        ? { ...item, estado: 'REEMPLAZADO' as const }
        : item,
    );
  return [issued, ...rest].slice(0, MAX_QR_HISTORY);
}

/** Una clave por acción explícita del usuario (cada clic genera una nueva). */
export function createQrIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `qr-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/**
 * Valida `validezSegundos` contra el contrato (entero entre 30 y 3600).
 * Devuelve el valor normalizado o un mensaje de error para mostrar en la UI.
 */
export function validateQrTtl(raw: unknown): { ok: true; value: number } | { ok: false; error: string } {
  const value = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return { ok: false, error: 'La validez debe ser un número entero de segundos.' };
  }
  if (value < QR_TTL_MIN_SECONDS || value > QR_TTL_MAX_SECONDS) {
    return {
      ok: false,
      error: `La validez debe estar entre ${QR_TTL_MIN_SECONDS} y ${QR_TTL_MAX_SECONDS} segundos.`,
    };
  }
  return { ok: true, value };
}

export async function generateTripQr(
  apiBase: string,
  params: { viajeId: string; clienteId: string; validezSegundos: number },
): Promise<GeneratedQrState> {
  const viajeId = params.viajeId.trim();
  const clienteId = params.clienteId.trim();
  const ttl = validateQrTtl(params.validezSegundos);
  if (!ttl.ok) {
    throw new Error(ttl.error);
  }

  const response = await authenticatedFetch(
    apiBase,
    `${apiBase}/viajes/${encodeURIComponent(viajeId)}/qr`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': createQrIdempotencyKey(),
      },
      body: JSON.stringify({
        clienteId,
        validezSegundos: ttl.value,
      }),
      signal: AbortSignal.timeout(QR_REQUEST_TIMEOUT_MS),
    },
    'SERVICIO',
  );

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401) {
      throw new Error('No autenticado (401): el backend no aceptó el JWT.');
    }
    if (response.status === 403) {
      throw new Error('Sin permiso (403): generar QR requiere rol CLIENTE (propio) o SERVICIO.');
    }
    const detail =
      (data as RawValidationBody)?.detail ||
      (data as RawValidationBody)?.message ||
      `Error HTTP ${response.status} al generar el QR.`;
    throw new Error(detail);
  }

  if (typeof data.token !== 'string' || data.token.trim().length === 0) {
    throw new Error('El backend respondió sin un token de QR válido.');
  }

  return {
    qrId: data.qrId || '',
    viajeId: data.viajeId || data.tripId || viajeId,
    clienteId,
    estado: data.estado || 'VIGENTE',
    token: data.token,
    expiraEn: data.expiraEn || data.expiresAt,
    validezSegundos: data.validezSegundos || data.ttlSeconds || ttl.value,
  };
}

export async function validateDriverQr(
  apiBase: string,
  params: { token: string; viajeId: string },
): Promise<QrValidationResult> {
  const token = params.token.trim();
  if (token.length > QR_TOKEN_MAX_LENGTH) {
    return {
      status: 'ERROR',
      badgeLabel: 'Token inválido',
      title: 'Token demasiado largo',
      detail: `El token no puede superar los ${QR_TOKEN_MAX_LENGTH} caracteres.`,
    };
  }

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
        token,
        viajeId: params.viajeId.trim(),
      }),
      signal: AbortSignal.timeout(QR_REQUEST_TIMEOUT_MS),
    },
    'SERVICIO',
  );

  const data = await response.json().catch(() => null);
  return classifyQrValidationResponse(response.status, data);
}
