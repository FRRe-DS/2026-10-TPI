import { authenticatedFetch, hasManualBearerToken } from '../../auth';
import type {
  PaginatedResponse,
  TicketCreatorRole,
  TicketFilterState,
  TicketReferenceType,
  TicketHistoryEntry,
  TicketStatus,
  UnifiedTicket,
  UpdateTicketStatusPayload,
} from './types';

export class TicketApiError extends Error {
  public statusCode: number;
  public details?: unknown;

  constructor(message: string, statusCode: number, details?: unknown) {
    super(message);
    this.name = 'TicketApiError';
    this.statusCode = statusCode;
    this.details = details;
  }
}

/**
 * Serializa los filtros de consulta para el endpoint GET /api/v1/tickets
 */
export function buildTicketFilterQuery(filters: Partial<TicketFilterState>): string {
  const params = new URLSearchParams();

  if (filters.estado && filters.estado !== 'TODOS') {
    params.set('estado', filters.estado);
  }

  if (filters.referenciaId && filters.referenciaId.trim()) {
    params.set('referenciaId', filters.referenciaId.trim());
  }

  if (typeof filters.page === 'number' && filters.page >= 0) {
    params.set('page', String(filters.page));
  }

  if (typeof filters.size === 'number' && filters.size > 0) {
    params.set('size', String(filters.size));
  }

  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

/**
 * Consulta la lista paginada de tickets en el backend (GET /api/v1/tickets)
 */
export async function listTickets(
  apiBase: string,
  filters: Partial<TicketFilterState> = {},
  signal?: AbortSignal,
): Promise<PaginatedResponse<UnifiedTicket>> {
  const query = buildTicketFilterQuery(filters);
  const url = `${apiBase}/tickets${query}`;

  const res = await authenticatedFetch(apiBase, url, { method: 'GET', signal }, 'OPERADOR');

  if (!res.ok) {
    let errorMsg = `Error al obtener tickets (${res.status})`;
    try {
      const errJson = await res.json();
      errorMsg = errJson.message || errJson.detail || errorMsg;
    } catch {
      // ignore json parse error
    }
    throw new TicketApiError(errorMsg, res.status);
  }

  const data = await res.json();

  // Compatibilidad con ambos formatos de respuesta (paginado o arreglo directo)
  if (Array.isArray(data)) {
    return {
      page: 0,
      size: data.length,
      totalElementos: data.length,
      totalPaginas: 1,
      items: data,
      elementos: data,
    };
  }

  return {
    page: data.page ?? 0,
    size: data.size ?? 20,
    totalElementos: data.totalElementos ?? (data.items?.length || 0),
    totalPaginas: data.totalPaginas ?? 1,
    items: data.items ?? data.elementos ?? [],
    elementos: data.items ?? data.elementos ?? [],
  };
}

/**
 * Consulta el detalle completo de un ticket (GET /api/v1/tickets/:ticketId)
 */
export async function getTicketDetail(
  apiBase: string,
  ticketId: string,
  signal?: AbortSignal,
): Promise<UnifiedTicket> {
  if (!ticketId?.trim()) {
    throw new TicketApiError('El ID de ticket es requerido', 400);
  }

  const url = `${apiBase}/tickets/${encodeURIComponent(ticketId.trim())}`;
  const res = await authenticatedFetch(apiBase, url, { method: 'GET', signal }, 'OPERADOR');

  if (!res.ok) {
    let errorMsg = `Ticket no encontrado (${res.status})`;
    try {
      const errJson = await res.json();
      errorMsg = errJson.message || errJson.detail || errorMsg;
    } catch {
      // ignore
    }
    throw new TicketApiError(errorMsg, res.status);
  }

  return res.json();
}

/**
 * Consulta el historial forense de auditoría de un ticket (GET /api/v1/tickets/:ticketId/historial)
 */
export async function getTicketHistory(
  apiBase: string,
  ticketId: string,
  page = 0,
  size = 50,
  signal?: AbortSignal,
): Promise<PaginatedResponse<TicketHistoryEntry>> {
  if (!ticketId?.trim()) {
    throw new TicketApiError('El ID de ticket es requerido', 400);
  }

  const url = `${apiBase}/tickets/${encodeURIComponent(ticketId.trim())}/historial?page=${page}&size=${size}`;
  const res = await authenticatedFetch(apiBase, url, { method: 'GET', signal }, 'OPERADOR');

  if (!res.ok) {
    let errorMsg = `Error al consultar historial del ticket (${res.status})`;
    try {
      const errJson = await res.json();
      errorMsg = errJson.message || errJson.detail || errorMsg;
    } catch {
      // ignore
    }
    throw new TicketApiError(errorMsg, res.status);
  }

  const data = await res.json();
  return {
    page: data.page ?? 0,
    size: data.size ?? size,
    totalElementos: data.totalElementos ?? (data.items?.length || 0),
    totalPaginas: data.totalPaginas ?? 1,
    items: data.items ?? data.elementos ?? [],
  };
}

/**
 * Modifica el estado de un ticket y adjunta nota/resolución/motivo (PATCH /api/v1/tickets/:ticketId)
 */
export async function updateTicketStatus(
  apiBase: string,
  ticketId: string,
  payload: UpdateTicketStatusPayload,
): Promise<UnifiedTicket> {
  if (!ticketId?.trim()) {
    throw new TicketApiError('El ID de ticket es requerido', 400);
  }

  // Validación local en el cliente para evitar llamadas infructuosas
  if (payload.estado === 'RESUELTO' && (!payload.resolucion || payload.resolucion.trim().length < 5)) {
    throw new TicketApiError(
      'Para marcar el ticket como RESUELTO es obligatorio incluir una resolución descriptiva (mínimo 5 caracteres).',
      422,
    );
  }

  const bodyData: Record<string, string> = {
    estado: payload.estado,
  };

  if (payload.resolucion?.trim()) {
    bodyData.resolucion = payload.resolucion.trim();
  }
  if (payload.motivo?.trim()) {
    bodyData.motivo = payload.motivo.trim();
  }

  const url = `${apiBase}/tickets/${encodeURIComponent(ticketId.trim())}`;
  const res = await authenticatedFetch(
    apiBase,
    url,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyData),
    },
    'OPERADOR',
  );

  if (!res.ok) {
    let errorMsg = `Error al actualizar ticket (${res.status})`;
    let details: unknown;
    try {
      const errJson = await res.json();
      details = errJson;
      errorMsg = errJson.detail || errJson.message || errJson.title || errorMsg;
    } catch {
      // ignore
    }
    throw new TicketApiError(errorMsg, res.status, details);
  }

  return res.json();
}

/**
 * Determina las transiciones de estado permitidas según el estado actual en el backend
 */
export function getAllowedTransitions(currentStatus: string): TicketStatus[] {
  const norm = normalizeStatus(currentStatus);
  switch (norm) {
    case 'ABIERTO':
      return ['EN_REVISION'];
    case 'EN_REVISION':
      return ['RESUELTO'];
    case 'RESUELTO':
      // Desde RESUELTO se puede reabrir a EN_REVISION o cerrar definitivamente
      return ['EN_REVISION', 'CERRADO'];
    case 'CERRADO':
      // CERRADO es un estado terminal
      return [];
    default:
      return [];
  }
}

/** Límites de longitud del esquema `TicketNuevo` del contrato OpenAPI. */
export const TICKET_TITLE_MAX_LENGTH = 150;
export const TICKET_DESCRIPTION_MAX_LENGTH = 2000;
export const TICKET_REFERENCE_TYPES: TicketReferenceType[] = ['VIAJE', 'RESERVA', 'PAGO'];

export interface CreateTicketPayload {
  referenciaId: string;
  referenciaTipo: TicketReferenceType;
  titulo: string;
  descripcion: string;
  /**
   * Usuario (CLIENTE/CONDUCTOR) en cuyo nombre se registra el ticket. El contrato toma
   * el autor del `sub` del JWT, por eso en desarrollo se pide un token local con este
   * `sub`; no se envía en el cuerpo (`TicketNuevo` tiene additionalProperties: false).
   */
  usuarioId: string;
  rol: TicketCreatorRole;
  /** Una clave por acción explícita del usuario (reintentos del mismo envío la reutilizan). */
  idempotencyKey: string;
}

export function createTicketIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `ticket-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/**
 * Crea un nuevo ticket de soporte (POST /api/v1/tickets) respetando el contrato:
 * JWT de CLIENTE o CONDUCTOR, `Idempotency-Key` y cuerpo `TicketNuevo` estricto.
 */
export async function createTicket(
  apiBase: string,
  payload: CreateTicketPayload,
): Promise<UnifiedTicket> {
  const referenciaId = payload.referenciaId?.trim() ?? '';
  const titulo = payload.titulo?.trim() ?? '';
  const descripcion = payload.descripcion?.trim() ?? '';
  const usuarioId = payload.usuarioId?.trim() ?? '';

  if (!referenciaId || !titulo || !descripcion) {
    throw new TicketApiError(
      'La referencia, el título (asunto) y la descripción son obligatorios.',
      400,
    );
  }
  if (!usuarioId) {
    throw new TicketApiError('Indicá el identificador del usuario que reporta el ticket.', 400);
  }
  if (!TICKET_REFERENCE_TYPES.includes(payload.referenciaTipo)) {
    throw new TicketApiError('El tipo de referencia debe ser VIAJE, RESERVA o PAGO.', 400);
  }
  if (titulo.length > TICKET_TITLE_MAX_LENGTH || descripcion.length > TICKET_DESCRIPTION_MAX_LENGTH) {
    throw new TicketApiError(
      `El título admite hasta ${TICKET_TITLE_MAX_LENGTH} caracteres y la descripción hasta ${TICKET_DESCRIPTION_MAX_LENGTH}.`,
      400,
    );
  }
  if (!payload.idempotencyKey?.trim()) {
    throw new TicketApiError('Falta la Idempotency-Key de la solicitud.', 400);
  }

  const url = `${apiBase}/tickets`;
  const res = await authenticatedFetch(
    apiBase,
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': payload.idempotencyKey.trim(),
      },
      body: JSON.stringify({
        referencia: {
          tipo: payload.referenciaTipo,
          id: referenciaId,
        },
        titulo,
        descripcion,
      }),
    },
    payload.rol,
    usuarioId,
  );

  if (!res.ok) {
    if (res.status === 403) {
      throw new TicketApiError(
        hasManualBearerToken()
          ? 'El JWT cargado no tiene rol CLIENTE o CONDUCTOR: POST /api/v1/tickets no admite OPERADOR.'
          : 'Sin permiso para crear tickets (se requiere rol CLIENTE o CONDUCTOR).',
        403,
      );
    }
    let errorMsg = `Error al crear ticket (${res.status})`;
    try {
      const errJson = await res.json();
      errorMsg = errJson.detail || errJson.message || errorMsg;
    } catch {
      // ignore
    }
    throw new TicketApiError(errorMsg, res.status);
  }

  return res.json();
}

/**
 * Normaliza estados en inglés o español hacia el estándar canónico en español
 */
export function normalizeStatus(status: string): TicketStatus {
  const upper = (status || '').toUpperCase().trim();
  if (upper === 'OPEN' || upper === 'ABIERTO') return 'ABIERTO';
  if (upper === 'IN_PROGRESS' || upper === 'EN_REVISION' || upper === 'EN_CURSO') return 'EN_REVISION';
  if (upper === 'RESOLVED' || upper === 'RESUELTO') return 'RESUELTO';
  if (upper === 'CLOSED' || upper === 'CERRADO') return 'CERRADO';
  return 'ABIERTO';
}

/**
 * Formatea fechas ISO a un formato legible en español
 */
export function formatTicketDate(isoDate?: string): string {
  if (!isoDate) return '—';
  try {
    const d = new Date(isoDate);
    if (isNaN(d.getTime())) return isoDate;
    return new Intl.DateTimeFormat('es-AR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(d);
  } catch {
    return isoDate;
  }
}

/**
 * Devuelve clases utilitarias de Tailwind y etiquetas para los badges de estado
 */
export function getStatusBadgeConfig(status: string): {
  bg: string;
  text: string;
  border: string;
  dot: string;
  label: string;
} {
  const norm = normalizeStatus(status);
  switch (norm) {
    case 'ABIERTO':
      return {
        bg: 'bg-amber-500/10',
        text: 'text-amber-400',
        border: 'border-amber-500/30',
        dot: 'bg-amber-400',
        label: 'Abierto',
      };
    case 'EN_REVISION':
      return {
        bg: 'bg-sky-500/10',
        text: 'text-sky-400',
        border: 'border-sky-500/30',
        dot: 'bg-sky-400',
        label: 'En Revisión',
      };
    case 'RESUELTO':
      return {
        bg: 'bg-emerald-500/10',
        text: 'text-emerald-400',
        border: 'border-emerald-500/30',
        dot: 'bg-emerald-400',
        label: 'Resuelto',
      };
    case 'CERRADO':
      return {
        bg: 'bg-slate-500/10',
        text: 'text-slate-400',
        border: 'border-slate-500/30',
        dot: 'bg-slate-400',
        label: 'Cerrado',
      };
    default:
      return {
        bg: 'bg-gray-500/10',
        text: 'text-gray-400',
        border: 'border-gray-500/30',
        dot: 'bg-gray-400',
        label: status,
      };
  }
}
