import React, { useEffect, useState, useCallback, useRef } from 'react';
import {
  Clock,
  ArrowRight,
  User,
  AlertCircle,
  CheckCircle,
  RefreshCw,
  Lock,
  MessageSquare,
} from 'lucide-react';
import {
  formatTicketDate,
  getStatusBadgeConfig,
  getTicketHistory,
} from '../ticketService';
import type { TicketHistoryEntry } from '../types';

interface TicketHistoryTimelineProps {
  ticketId: string;
  apiBase: string;
}

export const TicketHistoryTimeline: React.FC<TicketHistoryTimelineProps> = ({
  ticketId,
  apiBase,
}) => {
  const [history, setHistory] = useState<TicketHistoryEntry[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const controllerRef = useRef<AbortController | null>(null);

  // Cancela la consulta anterior para que una respuesta tardía de otro ticket no pise la actual.
  const fetchHistory = useCallback(async () => {
    if (!ticketId) return;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const res = await getTicketHistory(apiBase, ticketId, 0, 50, controller.signal);
      if (!controller.signal.aborted) {
        setHistory(res.items || []);
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      const msg = err instanceof Error ? err.message : 'Error al cargar el historial forense';
      setError(msg);
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [apiBase, ticketId]);

  useEffect(() => {
    setHistory([]);
    fetchHistory();
    return () => controllerRef.current?.abort();
  }, [fetchHistory]);

  const renderStatusIcon = (estadoNuevo: string) => {
    const upper = (estadoNuevo || '').toUpperCase();
    if (upper === 'RESUELTO' || upper === 'RESOLVED') {
      return <CheckCircle size={14} className="text-emerald-400" />;
    }
    if (upper === 'CERRADO' || upper === 'CLOSED') {
      return <Lock size={14} className="text-slate-400" />;
    }
    if (upper === 'EN_REVISION' || upper === 'IN_PROGRESS') {
      return <RefreshCw size={14} className="text-sky-400" />;
    }
    return <Clock size={14} className="text-amber-400" />;
  };

  return (
    <div className="space-y-4">
      {/* Encabezado del Historial */}
      <div className="flex items-center justify-between pb-3 border-b border-white/10">
        <div className="flex items-center gap-2">
          <Clock size={16} className="text-indigo-400" />
          <h4 className="text-sm font-semibold text-slate-200 uppercase tracking-wider">
            Historial Forense y Auditoría
          </h4>
        </div>
        <button
          type="button"
          onClick={fetchHistory}
          disabled={loading}
          aria-label="Actualizar historial forense"
          title="Actualizar historial"
          className="p-1.5 rounded-lg border border-white/10 hover:bg-slate-800 text-slate-400 hover:text-slate-200 transition-colors disabled:opacity-50"
        >
          <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>

      {/* Estado: Cargando */}
      {loading && (
        <div className="py-8 flex flex-col items-center justify-center gap-2 text-slate-400">
          <RefreshCw size={20} className="animate-spin text-indigo-400" />
          <span className="text-xs">Cargando eventos de auditoría...</span>
        </div>
      )}

      {/* Estado: Error */}
      {!loading && error && (
        <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-400 text-xs flex items-start gap-2.5">
          <AlertCircle size={16} className="shrink-0 mt-0.5" />
          <div className="flex-1">
            <p className="font-semibold">Error al consultar auditoría</p>
            <p className="text-rose-300/80 mt-0.5">{error}</p>
          </div>
        </div>
      )}

      {/* Estado: Vacío */}
      {!loading && !error && history.length === 0 && (
        <div className="py-8 text-center text-slate-500 text-xs">
          No se registran transiciones de estado previas para este ticket.
        </div>
      )}

      {/* Lista / Timeline */}
      {!loading && !error && history.length > 0 && (
        <div className="relative pl-6 space-y-6 before:absolute before:left-2.5 before:top-2 before:bottom-2 before:w-0.5 before:bg-slate-800">
          {history.map((entry, idx) => {
            // `estadoAnterior` es opcional en el contrato (no existe en la creación del ticket).
            const configPrev = entry.estadoAnterior
              ? getStatusBadgeConfig(entry.estadoAnterior)
              : { bg: 'bg-indigo-500/10', text: 'text-indigo-300', border: 'border-indigo-500/30', label: 'Creación' };
            const configNext = getStatusBadgeConfig(entry.estadoNuevo);

            return (
              <div key={`${entry.cambiadoEn}-${entry.estadoNuevo}-${idx}`} className="relative group">
                {/* Punto indicador */}
                <div className="absolute -left-[19px] top-1.5 w-4 h-4 rounded-full bg-slate-900 border-2 border-indigo-500 flex items-center justify-center">
                  <div className="w-1.5 h-1.5 rounded-full bg-indigo-400" />
                </div>

                <div className="bg-slate-950/60 border border-white/5 rounded-xl p-3.5 space-y-2.5 hover:border-white/10 transition-colors">
                  {/* Fila superior: Transición y Fecha */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    {/* Badges de transición */}
                    <div className="flex items-center gap-1.5 text-xs">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-md font-medium text-[11px] border ${configPrev.bg} ${configPrev.text} ${configPrev.border}`}
                      >
                        {configPrev.label}
                      </span>
                      <ArrowRight size={12} className="text-slate-500" />
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-medium text-[11px] border ${configNext.bg} ${configNext.text} ${configNext.border}`}
                      >
                        {renderStatusIcon(entry.estadoNuevo)}
                        {configNext.label}
                      </span>
                    </div>

                    {/* Fecha */}
                    <span className="text-[11px] text-slate-400 font-mono">
                      {formatTicketDate(entry.cambiadoEn)}
                    </span>
                  </div>

                  {/* Actor responsable */}
                  <div className="flex items-center gap-1.5 text-xs text-slate-400">
                    <User size={12} className="text-slate-500" />
                    <span>Operador / Actor:</span>
                    <span className="font-mono text-slate-300 font-medium bg-slate-800/80 px-1.5 py-0.5 rounded text-[11px]">
                      {entry.actorId}
                    </span>
                  </div>

                  {/* Motivo o Resolución */}
                  {entry.motivo && (
                    <div className="mt-2 p-2.5 rounded-lg bg-slate-900/90 border border-white/5 text-xs text-slate-300 flex items-start gap-2">
                      <MessageSquare size={13} className="text-indigo-400 shrink-0 mt-0.5" />
                      <div className="space-y-0.5">
                        <span className="text-[10px] uppercase font-semibold text-slate-400 block tracking-wider">
                          Observación / Nota forense:
                        </span>
                        <p className="whitespace-pre-wrap leading-relaxed text-slate-200">
                          {entry.motivo}
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
