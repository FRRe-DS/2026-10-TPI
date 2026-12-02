export type TicketStatus = 'ABIERTO' | 'EN_REVISION' | 'RESUELTO' | 'CERRADO';

export type TicketStatusFilter = 'TODOS' | 'ABIERTO' | 'EN_REVISION' | 'RESUELTO' | 'CERRADO';

/** Enum oficial `TipoReferenciaTicket` del contrato OpenAPI. */
export type TicketReferenceType = 'VIAJE' | 'RESERVA' | 'PAGO';

/** Rol con el que se registra un ticket (POST /api/v1/tickets exige CLIENTE o CONDUCTOR). */
export type TicketCreatorRole = 'CLIENTE' | 'CONDUCTOR';

export interface TicketReference {
  tipo: TicketReferenceType | string;
  id: string;
}

export interface UnifiedTicket {
  ticketId: string;
  id: string;
  codigoTicket: string;
  ticketNumber: string;
  usuarioId: string;
  createdBy: string;
  rol?: string;
  referencia: TicketReference;
  referenceId: string;
  referenceType: string;
  titulo: string;
  subject: string;
  descripcion: string;
  description: string;
  estado: TicketStatus;
  status: 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED' | string;
  prioridad: 'BAJA' | 'MEDIA' | 'ALTA' | 'URGENTE' | string;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT' | string;
  resolucion?: string;
  resolutionNote?: string;
  asignadoA?: string;
  assignedTo?: string;
  creadoEn: string;
  createdAt: string;
  actualizadoEn: string;
  updatedAt: string;
  cerradoEn?: string;
}

export interface TicketHistoryEntry {
  estadoAnterior?: string;
  estadoNuevo: string;
  actorId: string;
  motivo?: string;
  cambiadoEn: string;
}

export interface PaginatedResponse<T> {
  page: number;
  size: number;
  totalElementos: number;
  totalPaginas: number;
  items: T[];
  elementos?: T[];
}

export interface TicketFilterState {
  estado: TicketStatusFilter;
  referenciaId: string;
  page: number;
  size: number;
}

export interface UpdateTicketStatusPayload {
  estado: TicketStatus;
  resolucion?: string;
  motivo?: string;
}
