import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  Copy,
  Check,
  User,
  Calendar,
  Layers,
  LifeBuoy,
  MessageSquare,
  Send,
  AlertCircle,
} from 'lucide-react';
import { TicketHistoryTimeline } from './TicketHistoryTimeline';
import {
  formatTicketDate,
  getStatusBadgeConfig,
  normalizeStatus,
} from '../ticketService';
import type { UnifiedTicket } from '../types';

interface TicketDetailModalProps {
  ticket: UnifiedTicket | null;
  isOpen: boolean;
  onClose: () => void;
  onOpenStatusModal: (ticket: UnifiedTicket) => void;
  apiBase: string;
}

export const TicketDetailModal: React.FC<TicketDetailModalProps> = ({
  ticket,
  isOpen,
  onClose,
  onOpenStatusModal,
  apiBase,
}) => {
  const [copiedCode, setCopiedCode] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const copyTimerRef = useRef<number | undefined>(undefined);

  // Limpia el temporizador de "copiado" al desmontar el modal.
  useEffect(() => () => window.clearTimeout(copyTimerRef.current), []);

  // Close on Escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || !ticket) return null;

  const currentStatusNorm = normalizeStatus(ticket.estado || ticket.status);
  const statusConfig = getStatusBadgeConfig(ticket.estado || ticket.status);
  const isTerminalClosed = currentStatusNorm === 'CERRADO';

  const handleCopyCode = async () => {
    const code = ticket.codigoTicket || ticket.ticketNumber;
    if (!code) return;
    window.clearTimeout(copyTimerRef.current);
    try {
      // navigator.clipboard sólo existe en contextos seguros (HTTPS o localhost).
      await navigator.clipboard.writeText(code);
      setCopyError(false);
      setCopiedCode(true);
    } catch {
      setCopiedCode(false);
      setCopyError(true);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedCode(false);
      setCopyError(false);
    }, 2000);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-detail-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-950/80 backdrop-blur-sm overflow-y-auto"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="relative w-full max-w-3xl bg-slate-900 border border-white/10 rounded-2xl shadow-2xl overflow-hidden my-6 max-h-[90vh] flex flex-col">
        {/* Cabecera */}
        <div className="px-6 py-5 border-b border-white/10 flex items-center justify-between bg-slate-950/50 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-500/10 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
              <LifeBuoy size={20} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 id="modal-detail-title" className="text-base sm:text-lg font-bold text-white">
                  Ticket {ticket.codigoTicket || ticket.ticketNumber}
                </h3>
                <button
                  type="button"
                  onClick={handleCopyCode}
                  title="Copiar código de ticket"
                  aria-label="Copiar código de ticket"
                  className="p-1 rounded-md hover:bg-slate-800 text-slate-400 hover:text-white transition-colors text-xs inline-flex items-center gap-1"
                >
                  {copiedCode ? <Check size={13} className="text-emerald-400" /> : <Copy size={13} />}
                </button>
                <span role="status" aria-live="polite" className="text-[11px]">
                  {copiedCode && <span className="text-emerald-400">Copiado</span>}
                  {copyError && <span className="text-amber-400">No se pudo copiar</span>}
                </span>
              </div>
              <p className="text-xs text-slate-400 font-mono truncate max-w-xs sm:max-w-md">
                ID: {ticket.ticketId || ticket.id}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {/* Badge de Estado */}
            <span
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold border ${statusConfig.bg} ${statusConfig.text} ${statusConfig.border}`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${statusConfig.dot}`} />
              {statusConfig.label}
            </span>

            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar detalle"
              className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Contenido scrolleable */}
        <div className="p-6 space-y-6 overflow-y-auto flex-1">
          {/* Metadatos en Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {/* Referencia */}
            <div className="p-3.5 rounded-xl bg-slate-950/60 border border-white/5 space-y-1">
              <span className="text-[11px] uppercase tracking-wider font-semibold text-slate-400 flex items-center gap-1.5">
                <Layers size={13} className="text-indigo-400" />
                Referencia
              </span>
              <p className="text-xs font-mono font-medium text-slate-200 truncate">
                {ticket.referencia?.tipo || ticket.referenceType}: {ticket.referencia?.id || ticket.referenceId}
              </p>
            </div>

            {/* Usuario / Creador */}
            <div className="p-3.5 rounded-xl bg-slate-950/60 border border-white/5 space-y-1">
              <span className="text-[11px] uppercase tracking-wider font-semibold text-slate-400 flex items-center gap-1.5">
                <User size={13} className="text-sky-400" />
                Creado Por
              </span>
              <p className="text-xs font-medium text-slate-200 truncate">
                {ticket.usuarioId || ticket.createdBy}
              </p>
            </div>

            {/* Prioridad */}
            <div className="p-3.5 rounded-xl bg-slate-950/60 border border-white/5 space-y-1">
              <span className="text-[11px] uppercase tracking-wider font-semibold text-slate-400 flex items-center gap-1.5">
                <AlertCircle size={13} className="text-amber-400" />
                Prioridad
              </span>
              <p className="text-xs font-medium text-amber-300">
                {ticket.prioridad || ticket.priority || 'MEDIA'}
              </p>
            </div>

            {/* Fecha de Creación */}
            <div className="p-3.5 rounded-xl bg-slate-950/60 border border-white/5 space-y-1">
              <span className="text-[11px] uppercase tracking-wider font-semibold text-slate-400 flex items-center gap-1.5">
                <Calendar size={13} className="text-emerald-400" />
                Fecha Creación
              </span>
              <p className="text-xs font-mono text-slate-200">
                {formatTicketDate(ticket.creadoEn || ticket.createdAt)}
              </p>
            </div>
          </div>

          {/* Asunto y Descripción */}
          <div className="p-4 rounded-xl bg-slate-950/60 border border-white/5 space-y-3">
            <div>
              <span className="text-[11px] uppercase tracking-wider font-semibold text-slate-400 block mb-1">
                Asunto / Título
              </span>
              <h4 className="text-base font-semibold text-white">
                {ticket.titulo || ticket.subject}
              </h4>
            </div>

            <div className="pt-2 border-t border-white/5">
              <span className="text-[11px] uppercase tracking-wider font-semibold text-slate-400 block mb-1.5">
                Descripción del Reclamo o Consulta
              </span>
              <p className="text-xs sm:text-sm text-slate-300 leading-relaxed whitespace-pre-wrap">
                {ticket.descripcion || ticket.description}
              </p>
            </div>
          </div>

          {/* Resolución actual si existe */}
          {(ticket.resolucion || ticket.resolutionNote) && (
            <div className="p-4 rounded-xl bg-emerald-950/20 border border-emerald-500/20 space-y-2">
              <span className="text-xs uppercase tracking-wider font-semibold text-emerald-400 flex items-center gap-1.5">
                <MessageSquare size={14} />
                Resolución Registrada
              </span>
              <p className="text-xs sm:text-sm text-emerald-200 leading-relaxed whitespace-pre-wrap">
                {ticket.resolucion || ticket.resolutionNote}
              </p>
            </div>
          )}

          {/* Componente de Historial Forense y Auditoría */}
          <div className="p-4 sm:p-5 rounded-xl bg-slate-950/40 border border-white/5">
            <TicketHistoryTimeline
              ticketId={ticket.ticketId || ticket.id}
              apiBase={apiBase}
            />
          </div>
        </div>

        {/* Footer con acciones */}
        <div className="px-6 py-4 border-t border-white/10 bg-slate-950/50 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="text-xs text-slate-400">
            Última actualización: {formatTicketDate(ticket.actualizadoEn || ticket.updatedAt)}
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-white/10 bg-slate-800/60 hover:bg-slate-800 text-xs sm:text-sm text-slate-300 font-medium transition-colors"
            >
              Cerrar
            </button>

            {!isTerminalClosed && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenStatusModal(ticket);
                }}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 active:scale-95 text-xs sm:text-sm text-white font-semibold shadow-lg shadow-indigo-600/30 transition-all"
              >
                <Send size={15} />
                <span>Gestionar / Responder</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
