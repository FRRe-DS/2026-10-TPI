import React from 'react';
import {
  Eye,
  Send,
  Calendar,
  User,
  Layers,
  ChevronLeft,
  ChevronRight,
  LifeBuoy,
  RefreshCw,
} from 'lucide-react';
import {
  formatTicketDate,
  getStatusBadgeConfig,
  normalizeStatus,
} from '../ticketService';
import type { UnifiedTicket } from '../types';

interface TicketTableProps {
  tickets: UnifiedTicket[];
  loading: boolean;
  page: number;
  size: number;
  totalPaginas: number;
  totalElementos: number;
  onPageChange: (newPage: number) => void;
  onViewDetail: (ticket: UnifiedTicket) => void;
  onManageStatus: (ticket: UnifiedTicket) => void;
}

export const TicketTable: React.FC<TicketTableProps> = ({
  tickets,
  loading,
  page,
  size,
  totalPaginas,
  totalElementos,
  onPageChange,
  onViewDetail,
  onManageStatus,
}) => {
  const startItem = totalElementos === 0 ? 0 : page * size + 1;
  const endItem = Math.min((page + 1) * size, totalElementos);

  return (
    <div className="bg-slate-900/60 backdrop-blur-md border border-white/10 rounded-2xl shadow-xl overflow-hidden flex flex-col">
      {/* ─── VISTA DESKTOP: TABLA ────────────────────────────────────────── */}
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs sm:text-sm">
          <thead>
            <tr className="border-b border-white/10 bg-slate-950/50 text-slate-400 font-semibold uppercase tracking-wider text-[11px]">
              <th className="py-3.5 px-4">Código</th>
              <th className="py-3.5 px-4">Referencia</th>
              <th className="py-3.5 px-4">Asunto / Título</th>
              <th className="py-3.5 px-4">Creado Por</th>
              <th className="py-3.5 px-4">Estado</th>
              <th className="py-3.5 px-4">Fecha</th>
              <th className="py-3.5 px-4 text-right">Acciones</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/5 text-slate-300">
            {loading && tickets.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-12 text-center text-slate-400">
                  <div className="flex flex-col items-center justify-center gap-2">
                    <RefreshCw size={24} className="animate-spin text-indigo-400" />
                    <span>Cargando tickets de soporte...</span>
                  </div>
                </td>
              </tr>
            ) : tickets.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-12 text-center text-slate-500">
                  <div className="flex flex-col items-center justify-center gap-2">
                    <LifeBuoy size={28} className="text-slate-600" />
                    <p className="text-sm font-medium text-slate-400">No se encontraron tickets</p>
                    <p className="text-xs text-slate-500">Intente modificar los filtros de búsqueda.</p>
                  </div>
                </td>
              </tr>
            ) : (
              tickets.map((t) => {
                const config = getStatusBadgeConfig(t.estado || t.status);
                const isClosed = normalizeStatus(t.estado || t.status) === 'CERRADO';

                return (
                  <tr
                    key={t.ticketId || t.id}
                    className="hover:bg-white/[0.02] transition-colors group"
                  >
                    {/* Código */}
                    <td className="py-3.5 px-4 font-mono font-semibold text-white whitespace-nowrap">
                      {t.codigoTicket || t.ticketNumber}
                    </td>

                    {/* Referencia */}
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-500/10 text-indigo-300 border border-indigo-500/20 text-xs font-mono">
                        {t.referencia?.tipo || t.referenceType}: {t.referencia?.id || t.referenceId}
                      </span>
                    </td>

                    {/* Asunto */}
                    <td className="py-3.5 px-4 max-w-xs">
                      <div className="font-medium text-slate-200 truncate">{t.titulo || t.subject}</div>
                      <div className="text-xs text-slate-500 truncate">{t.descripcion || t.description}</div>
                    </td>

                    {/* Creado Por */}
                    <td className="py-3.5 px-4 text-slate-400 text-xs whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <User size={13} className="text-slate-500" />
                        <span className="truncate max-w-[140px]">{t.usuarioId || t.createdBy}</span>
                      </div>
                    </td>

                    {/* Estado Badge */}
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border ${config.bg} ${config.text} ${config.border}`}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full ${config.dot}`} />
                        {config.label}
                      </span>
                    </td>

                    {/* Fecha */}
                    <td className="py-3.5 px-4 text-slate-400 text-xs whitespace-nowrap font-mono">
                      {formatTicketDate(t.creadoEn || t.createdAt)}
                    </td>

                    {/* Acciones */}
                    <td className="py-3.5 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onViewDetail(t)}
                          title="Ver detalle e historial"
                          aria-label={`Ver detalle del ticket ${t.codigoTicket || t.ticketNumber}`}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-white/10 bg-slate-800/60 hover:bg-slate-800 text-slate-300 text-xs font-medium transition-colors"
                        >
                          <Eye size={13} />
                          <span>Detalle</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => onManageStatus(t)}
                          disabled={isClosed}
                          aria-disabled={isClosed}
                          title={isClosed ? 'Ticket cerrado (solo lectura)' : 'Gestionar estado / responder'}
                          aria-label={`Gestionar ticket ${t.codigoTicket || t.ticketNumber}`}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                            isClosed
                              ? 'border border-white/5 bg-slate-800/30 text-slate-500 cursor-default'
                              : 'border border-indigo-500/30 bg-indigo-600/20 hover:bg-indigo-600/30 text-indigo-300'
                          }`}
                        >
                          <Send size={13} />
                          <span>{isClosed ? 'Cerrado' : 'Gestionar'}</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* ─── VISTA MOBILE: CARDS (< 768px) ──────────────────────────────── */}
      <div className="block md:hidden p-4 space-y-3.5">
        {loading && tickets.length === 0 ? (
          <div className="py-12 text-center text-slate-400">
            <RefreshCw size={24} className="animate-spin text-indigo-400 mx-auto mb-2" />
            <span>Cargando tickets...</span>
          </div>
        ) : tickets.length === 0 ? (
          <div className="py-12 text-center text-slate-500">
            <LifeBuoy size={28} className="text-slate-600 mx-auto mb-2" />
            <p className="text-sm font-medium text-slate-400">No se encontraron tickets</p>
            <p className="text-xs text-slate-500 mt-1">Modifique los filtros o intente refrescar.</p>
          </div>
        ) : (
          tickets.map((t) => {
            const config = getStatusBadgeConfig(t.estado || t.status);
            const isClosed = normalizeStatus(t.estado || t.status) === 'CERRADO';

            return (
              <div
                key={t.ticketId || t.id}
                className="bg-slate-950/60 border border-white/5 rounded-xl p-4 space-y-3 hover:border-white/10 transition-colors"
              >
                {/* Cabecera del Card */}
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-bold text-white text-sm">
                    {t.codigoTicket || t.ticketNumber}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${config.bg} ${config.text} ${config.border}`}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${config.dot}`} />
                    {config.label}
                  </span>
                </div>

                {/* Referencia y Creador */}
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-500/10 text-indigo-300 border border-indigo-500/20 font-mono text-[11px]">
                    <Layers size={11} />
                    {t.referencia?.tipo || t.referenceType}: {t.referencia?.id || t.referenceId}
                  </span>
                  <span className="text-slate-400 text-[11px] flex items-center gap-1 truncate max-w-[180px]">
                    <User size={11} className="text-slate-500" />
                    {t.usuarioId || t.createdBy}
                  </span>
                </div>

                {/* Título y Descripción */}
                <div>
                  <h4 className="text-sm font-semibold text-slate-200 line-clamp-1">
                    {t.titulo || t.subject}
                  </h4>
                  <p className="text-xs text-slate-400 line-clamp-2 mt-0.5">
                    {t.descripcion || t.description}
                  </p>
                </div>

                {/* Footer del Card */}
                <div className="flex items-center justify-between pt-2 border-t border-white/5 gap-2">
                  <span className="text-[11px] text-slate-500 font-mono flex items-center gap-1">
                    <Calendar size={11} />
                    {formatTicketDate(t.creadoEn || t.createdAt)}
                  </span>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onViewDetail(t)}
                      aria-label={`Ver detalle ${t.codigoTicket || t.ticketNumber}`}
                      className="px-3 py-1.5 rounded-lg border border-white/10 bg-slate-800/60 hover:bg-slate-800 text-xs font-medium text-slate-300 transition-colors"
                    >
                      Detalle
                    </button>
                    <button
                      type="button"
                      onClick={() => onManageStatus(t)}
                      disabled={isClosed}
                      aria-disabled={isClosed}
                      aria-label={`Gestionar ${t.codigoTicket || t.ticketNumber}`}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                        isClosed
                          ? 'border border-white/5 bg-slate-800/30 text-slate-500'
                          : 'border border-indigo-500/30 bg-indigo-600/20 text-indigo-300'
                      }`}
                    >
                      {isClosed ? 'Cerrado' : 'Gestionar'}
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* ─── PAGINACIÓN ─────────────────────────────────────────────────── */}
      <div className="px-4 py-3.5 border-t border-white/10 bg-slate-950/40 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-400">
        <div>
          Mostrando <span className="font-semibold text-slate-200">{startItem}</span> a{' '}
          <span className="font-semibold text-slate-200">{endItem}</span> de{' '}
          <span className="font-semibold text-slate-200">{totalElementos}</span> tickets
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onPageChange(page - 1)}
            disabled={page <= 0 || loading}
            aria-label="Página anterior"
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-white/10 bg-slate-800/50 hover:bg-slate-800 text-slate-300 font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <ChevronLeft size={14} />
            <span>Anterior</span>
          </button>

          <span className="px-2 font-mono text-slate-300">
            {page + 1} / {totalPaginas}
          </span>

          <button
            type="button"
            onClick={() => onPageChange(page + 1)}
            disabled={page + 1 >= totalPaginas || loading}
            aria-label="Página siguiente"
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-white/10 bg-slate-800/50 hover:bg-slate-800 text-slate-300 font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <span>Siguiente</span>
            <ChevronRight size={14} />
          </button>
        </div>
      </div>
    </div>
  );
};
