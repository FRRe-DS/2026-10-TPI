import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  CheckCircle,
  AlertTriangle,
  Clock,
  ShieldCheck,
  RefreshCw,
  X,
} from 'lucide-react';
import { TicketFilters } from './components/TicketFilters';
import { TicketTable } from './components/TicketTable';
import { TicketDetailModal } from './components/TicketDetailModal';
import { TicketStatusModal } from './components/TicketStatusModal';
import { CreateTicketModal } from './components/CreateTicketModal';
import {
  listTickets,
  getTicketDetail,
  TicketApiError,
  normalizeStatus,
} from './ticketService';
import type {
  TicketFilterState,
  UnifiedTicket,
} from './types';

interface TicketsBackofficeProps {
  apiBase: string;
}

/** Espera tras la última tecla antes de consultar por referencia. */
const REFERENCE_SEARCH_DEBOUNCE_MS = 350;

export const TicketsBackoffice: React.FC<TicketsBackofficeProps> = ({ apiBase }) => {
  // Estado de los filtros y paginación
  const [filters, setFilters] = useState<TicketFilterState>({
    estado: 'TODOS',
    referenciaId: '',
    page: 0,
    size: 10,
  });

  // Texto tipeado en el buscador; se aplica a `filters` con debounce.
  const [referenciaInput, setReferenciaInput] = useState<string>('');

  // Estado de la lista
  const [tickets, setTickets] = useState<UnifiedTicket[]>([]);
  const [totalElementos, setTotalElementos] = useState<number>(0);
  const [totalPaginas, setTotalPaginas] = useState<number>(1);
  const [loading, setLoading] = useState<boolean>(true);

  // Modales
  const [selectedTicketForDetail, setSelectedTicketForDetail] = useState<UnifiedTicket | null>(null);
  const [isDetailOpen, setIsDetailOpen] = useState<boolean>(false);
  const [selectedTicketForStatus, setSelectedTicketForStatus] = useState<UnifiedTicket | null>(null);
  const [isStatusOpen, setIsStatusOpen] = useState<boolean>(false);
  const [isCreateOpen, setIsCreateOpen] = useState<boolean>(false);

  // Notificaciones / Toast
  const [toast, setToast] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Auto-dismiss toast after 6 seconds
  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => setToast(null), 6000);
      return () => clearTimeout(timer);
    }
  }, [toast]);

  const listControllerRef = useRef<AbortController | null>(null);
  const detailControllerRef = useRef<AbortController | null>(null);

  // Carga de tickets: cada consulta cancela la anterior para que una respuesta
  // fuera de orden no pise los resultados más recientes.
  const fetchTicketList = useCallback(async () => {
    listControllerRef.current?.abort();
    const controller = new AbortController();
    listControllerRef.current = controller;
    setLoading(true);
    try {
      const res = await listTickets(apiBase, filters, controller.signal);
      if (controller.signal.aborted) return;
      setTickets(res.items || []);
      setTotalElementos(res.totalElementos ?? 0);
      setTotalPaginas(Math.max(1, res.totalPaginas ?? 1));
    } catch (err) {
      if (controller.signal.aborted) return;
      const msg = err instanceof TicketApiError ? err.message : 'Error al conectar con el servicio de tickets';
      setToast({ type: 'error', message: msg });
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [apiBase, filters]);

  useEffect(() => {
    fetchTicketList();
  }, [fetchTicketList]);

  // Al desmontar se cancelan las consultas en vuelo.
  useEffect(
    () => () => {
      listControllerRef.current?.abort();
      detailControllerRef.current?.abort();
    },
    [],
  );

  // Debounce del buscador por referencia.
  useEffect(() => {
    const normalized = referenciaInput.trim();
    if (normalized === filters.referenciaId.trim()) return;
    const timer = window.setTimeout(() => {
      setFilters((prev) => ({ ...prev, referenciaId: normalized, page: 0 }));
    }, REFERENCE_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [referenciaInput, filters.referenciaId]);

  // Manejo de cambio de filtros: el texto de referencia pasa por el debounce,
  // salvo cuando se vacía (limpiar aplica de inmediato).
  const handleFilterChange = (partial: Partial<TicketFilterState>) => {
    const { referenciaId, ...rest } = partial;
    const next: Partial<TicketFilterState> = { ...rest };
    if (referenciaId !== undefined) {
      setReferenciaInput(referenciaId);
      if (referenciaId.trim() === '') {
        next.referenciaId = '';
      }
    }
    const changesFilters = Object.keys(next).some((key) => key !== 'page');
    if (!changesFilters) return;
    setFilters((prev) => ({
      ...prev,
      ...next,
      page: next.page ?? 0,
    }));
  };

  const handlePageChange = (newPage: number) => {
    setFilters((prev) => ({
      ...prev,
      page: newPage,
    }));
  };

  // Abrir detalle
  const handleViewDetail = async (ticket: UnifiedTicket) => {
    setSelectedTicketForDetail(ticket);
    setIsDetailOpen(true);
    // Refrescar detalle en segundo plano; si el operador abre otro ticket, se cancela este.
    detailControllerRef.current?.abort();
    const controller = new AbortController();
    detailControllerRef.current = controller;
    try {
      const fresh = await getTicketDetail(apiBase, ticket.ticketId || ticket.id, controller.signal);
      if (!controller.signal.aborted) {
        setSelectedTicketForDetail(fresh);
      }
    } catch {
      // Si falla (o se canceló) el detalle individual, mantenemos el del listado
    }
  };

  // Abrir modal de transición
  const handleManageStatus = (ticket: UnifiedTicket) => {
    setSelectedTicketForStatus(ticket);
    setIsStatusOpen(true);
  };

  // Callback de éxito tras actualizar estado
  const handleStatusUpdateSuccess = (updated: UnifiedTicket) => {
    const code = updated.codigoTicket || updated.ticketNumber;
    setToast({
      type: 'success',
      message: `El ticket ${code} ha transitado exitosamente al estado ${updated.estado || updated.status}.`,
    });

    // Actualizar lista en memoria y detalle si coincide
    setTickets((prev) =>
      prev.map((t) => ((t.ticketId || t.id) === (updated.ticketId || updated.id) ? updated : t)),
    );

    if (selectedTicketForDetail && (selectedTicketForDetail.ticketId || selectedTicketForDetail.id) === (updated.ticketId || updated.id)) {
      setSelectedTicketForDetail(updated);
    }

    // Refrescar lista completa
    fetchTicketList();
  };

  const handleCreateSuccess = (created: UnifiedTicket) => {
    const code = created.codigoTicket || created.ticketNumber;
    setToast({
      type: 'success',
      message: `Ticket ${code} registrado exitosamente en el sistema.`,
    });
    fetchTicketList();
  };

  // Métricas rápidas: cuentan sólo los tickets de la página visible (con los filtros aplicados).
  const countAbiertos = tickets.filter((t) => normalizeStatus(t.estado || t.status) === 'ABIERTO').length;
  const countRevision = tickets.filter((t) => normalizeStatus(t.estado || t.status) === 'EN_REVISION').length;
  const countResueltos = tickets.filter((t) => normalizeStatus(t.estado || t.status) === 'RESUELTO').length;
  const countCerrados = tickets.filter((t) => normalizeStatus(t.estado || t.status) === 'CERRADO').length;

  return (
    <div className="space-y-6">
      {/* ─── BANNER / TOAST DE NOTIFICACIÓN ───────────────────────────────── */}
      {toast && (
        <div
          role="alert"
          className={`flex items-center justify-between p-4 rounded-2xl border shadow-xl transition-all duration-300 ${
            toast.type === 'success'
              ? 'bg-emerald-950/60 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-950/60 border-rose-500/30 text-rose-300'
          }`}
        >
          <div className="flex items-center gap-3">
            {toast.type === 'success' ? (
              <CheckCircle size={20} className="text-emerald-400 shrink-0" />
            ) : (
              <AlertTriangle size={20} className="text-rose-400 shrink-0" />
            )}
            <p className="text-xs sm:text-sm font-medium">{toast.message}</p>
          </div>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Cerrar notificación"
            className="p-1 rounded-lg hover:bg-white/10 transition-colors text-slate-400 hover:text-white"
          >
            <X size={16} />
          </button>
        </div>
      )}

      {/* ─── TARJETAS DE RESUMEN OPERATIVO ───────────────────────────────── */}
      <p className="text-[11px] text-slate-400 -mb-3">
        Resumen de la página actual ({tickets.length} de {totalElementos} tickets con los filtros aplicados).
      </p>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-slate-900/60 backdrop-blur-md border border-white/10 rounded-2xl p-4 shadow-lg flex items-center justify-between">
          <div>
            <span className="text-xs text-slate-400 font-medium block">Abiertos</span>
            <span className="text-2xl font-bold font-heading text-amber-400">{countAbiertos}</span>
          </div>
          <div className="w-10 h-10 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400">
            <Clock size={18} />
          </div>
        </div>

        <div className="bg-slate-900/60 backdrop-blur-md border border-white/10 rounded-2xl p-4 shadow-lg flex items-center justify-between">
          <div>
            <span className="text-xs text-slate-400 font-medium block">En Revisión</span>
            <span className="text-2xl font-bold font-heading text-sky-400">{countRevision}</span>
          </div>
          <div className="w-10 h-10 rounded-xl bg-sky-500/10 border border-sky-500/20 flex items-center justify-center text-sky-400">
            <RefreshCw size={18} />
          </div>
        </div>

        <div className="bg-slate-900/60 backdrop-blur-md border border-white/10 rounded-2xl p-4 shadow-lg flex items-center justify-between">
          <div>
            <span className="text-xs text-slate-400 font-medium block">Resueltos</span>
            <span className="text-2xl font-bold font-heading text-emerald-400">{countResueltos}</span>
          </div>
          <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400">
            <CheckCircle size={18} />
          </div>
        </div>

        <div className="bg-slate-900/60 backdrop-blur-md border border-white/10 rounded-2xl p-4 shadow-lg flex items-center justify-between">
          <div>
            <span className="text-xs text-slate-400 font-medium block">Cerrados</span>
            <span className="text-2xl font-bold font-heading text-slate-400">{countCerrados}</span>
          </div>
          <div className="w-10 h-10 rounded-xl bg-slate-500/10 border border-slate-500/20 flex items-center justify-center text-slate-400">
            <ShieldCheck size={18} />
          </div>
        </div>
      </div>

      {/* ─── FILTROS Y CONTROLES ────────────────────────────────────────── */}
      <TicketFilters
        filters={{ ...filters, referenciaId: referenciaInput }}
        onChange={handleFilterChange}
        onRefresh={fetchTicketList}
        loading={loading}
        totalElementos={totalElementos}
        onOpenCreateModal={() => setIsCreateOpen(true)}
      />

      {/* ─── TABLA Y CARDS RESPONSIVAS ──────────────────────────────────── */}
      <TicketTable
        tickets={tickets}
        loading={loading}
        page={filters.page}
        size={filters.size}
        totalPaginas={totalPaginas}
        totalElementos={totalElementos}
        onPageChange={handlePageChange}
        onViewDetail={handleViewDetail}
        onManageStatus={handleManageStatus}
      />

      {/* ─── MODAL: DETALLE E HISTORIAL FORENSE ───────────────────────────── */}
      <TicketDetailModal
        ticket={selectedTicketForDetail}
        isOpen={isDetailOpen}
        onClose={() => setIsDetailOpen(false)}
        onOpenStatusModal={handleManageStatus}
        apiBase={apiBase}
      />

      {/* ─── MODAL: GESTIÓN DE TRANSICIÓN Y RESPUESTA ─────────────────────── */}
      <TicketStatusModal
        ticket={selectedTicketForStatus}
        isOpen={isStatusOpen}
        onClose={() => setIsStatusOpen(false)}
        onSuccess={handleStatusUpdateSuccess}
        apiBase={apiBase}
      />
      {/* ─── MODAL: CREAR NUEVO TICKET ─────────────────────────────────── */}
      <CreateTicketModal
        isOpen={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
        onSuccess={handleCreateSuccess}
        apiBase={apiBase}
      />
    </div>
  );
};
