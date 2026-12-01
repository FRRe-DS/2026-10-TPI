import React, { useState, useEffect } from 'react';
import {
  X,
  AlertTriangle,
  CheckCircle,
  Info,
  ShieldAlert,
  Send,
} from 'lucide-react';
import {
  getAllowedTransitions,
  getStatusBadgeConfig,
  normalizeStatus,
  updateTicketStatus,
  TicketApiError,
} from '../ticketService';
import type { TicketStatus, UnifiedTicket } from '../types';

interface TicketStatusModalProps {
  ticket: UnifiedTicket | null;
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (updated: UnifiedTicket) => void;
  apiBase: string;
}

export const TicketStatusModal: React.FC<TicketStatusModalProps> = ({
  ticket,
  isOpen,
  onClose,
  onSuccess,
  apiBase,
}) => {
  const [selectedTargetState, setSelectedTargetState] = useState<TicketStatus | ''>('');
  const [note, setNote] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const currentStatusNorm = ticket ? normalizeStatus(ticket.estado || ticket.status) : 'ABIERTO';
  const allowedTransitions = ticket ? getAllowedTransitions(currentStatusNorm) : [];

  // Reset form when modal opens or ticket changes
  useEffect(() => {
    if (isOpen && ticket) {
      const allowed = getAllowedTransitions(normalizeStatus(ticket.estado || ticket.status));
      setSelectedTargetState(allowed.length > 0 ? allowed[0] : '');
      setNote('');
      setErrorMessage(null);
    }
  }, [isOpen, ticket]);

  // Handle ESC key to close
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen && !isSubmitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isSubmitting, onClose]);

  if (!isOpen || !ticket) return null;

  const currentConfig = getStatusBadgeConfig(ticket.estado || ticket.status);
  const isTerminalClosed = currentStatusNorm === 'CERRADO';
  const isResolving = selectedTargetState === 'RESUELTO';
  const isReopening = currentStatusNorm === 'RESUELTO' && selectedTargetState === 'EN_REVISION';
  const isClosing = selectedTargetState === 'CERRADO';

  const isResolutionMissing = isResolving && (!note || note.trim().length < 5);
  const isReopenMotiveMissing = isReopening && (!note || note.trim().length < 3);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (!selectedTargetState) {
      setErrorMessage('Debe seleccionar un estado destino.');
      return;
    }

    if (isResolutionMissing) {
      setErrorMessage('Para resolver el ticket es obligatorio ingresar una resolución descriptiva (mínimo 5 letras).');
      return;
    }

    if (isReopenMotiveMissing) {
      setErrorMessage('Para reabrir el ticket debe indicar el motivo o nueva evidencia.');
      return;
    }

    setIsSubmitting(true);
    try {
      const payload = {
        estado: selectedTargetState,
        resolucion: isResolving ? note.trim() : undefined,
        motivo: isReopening || isClosing || (!isResolving && note.trim()) ? note.trim() : undefined,
      };

      const updated = await updateTicketStatus(apiBase, ticket.ticketId || ticket.id, payload);
      onSuccess(updated);
      onClose();
    } catch (err) {
      if (err instanceof TicketApiError) {
        setErrorMessage(err.message);
      } else {
        setErrorMessage('Ocurrió un error inesperado al actualizar el ticket.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-status-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm overflow-y-auto"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isSubmitting) {
          onClose();
        }
      }}
    >
      <div className="relative w-full max-w-lg bg-slate-900 border border-white/10 rounded-2xl shadow-2xl overflow-hidden my-8">
        {/* Cabecera del modal */}
        <div className="px-6 py-5 border-b border-white/10 flex items-center justify-between bg-slate-950/40">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-500/10 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
              <Send size={18} />
            </div>
            <div>
              <h3 id="modal-status-title" className="text-base sm:text-lg font-semibold text-white">
                Gestionar Ticket y Respuesta
              </h3>
              <p className="text-xs text-slate-400 font-mono">
                {ticket.codigoTicket || ticket.ticketNumber} • {ticket.referencia?.tipo || ticket.referenceType}: {ticket.referencia?.id || ticket.referenceId}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="Cerrar modal"
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition-colors disabled:opacity-50"
          >
            <X size={18} />
          </button>
        </div>

        {/* Cuerpo del modal */}
        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          {/* Alerta de Error */}
          {errorMessage && (
            <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-300 text-xs flex items-start gap-2.5">
              <AlertTriangle size={16} className="text-rose-400 shrink-0 mt-0.5" />
              <div className="flex-1 font-medium">{errorMessage}</div>
            </div>
          )}

          {/* Estado actual */}
          <div className="flex items-center justify-between p-3.5 rounded-xl bg-slate-950/60 border border-white/5">
            <span className="text-xs text-slate-400">Estado actual del ticket:</span>
            <span
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold border ${currentConfig.bg} ${currentConfig.text} ${currentConfig.border}`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${currentConfig.dot}`} />
              {currentConfig.label}
            </span>
          </div>

          {/* Ticket CERRADO (terminal) */}
          {isTerminalClosed ? (
            <div className="p-4 rounded-xl bg-slate-800/40 border border-slate-700/50 space-y-2">
              <div className="flex items-center gap-2 text-slate-300 text-sm font-semibold">
                <ShieldAlert size={18} className="text-slate-400" />
                Ticket con Cierre Definitivo
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                Este ticket se encuentra en estado <strong>CERRADO</strong>. Según las reglas de negocio y los contratos de integración de M8, el estado cerrado es terminal e irreversible para resguardar la validez de la auditoría.
              </p>
            </div>
          ) : (
            <>
              {/* Selección de Transición */}
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider">
                  Acción de Transición
                </label>
                <div className="grid grid-cols-1 gap-2.5">
                  {allowedTransitions.map((target) => {
                    const targetConfig = getStatusBadgeConfig(target);
                    const isSelected = selectedTargetState === target;

                    let actionTitle = `Avanzar a ${targetConfig.label}`;
                    let actionDesc = 'Modifica el estado del ticket en el backend.';

                    if (target === 'EN_REVISION' && currentStatusNorm === 'ABIERTO') {
                      actionTitle = 'Tomar caso (Iniciar Revisión)';
                      actionDesc = 'Asigna el ticket para análisis operativo.';
                    } else if (target === 'RESUELTO') {
                      actionTitle = 'Resolver Ticket';
                      actionDesc = 'Registra la solución técnica o respuesta definitiva.';
                    } else if (target === 'EN_REVISION' && currentStatusNorm === 'RESUELTO') {
                      actionTitle = 'Reabrir Ticket';
                      actionDesc = 'Devuelve el ticket a revisión por reclamo reiterado.';
                    } else if (target === 'CERRADO') {
                      actionTitle = 'Cerrar Ticket Definitivamente';
                      actionDesc = 'Cierre formal irreversible (auditoría final).';
                    }

                    return (
                      <label
                        key={target}
                        className={`flex items-start gap-3 p-3.5 rounded-xl border cursor-pointer transition-all ${
                          isSelected
                            ? 'bg-indigo-600/10 border-indigo-500 ring-1 ring-indigo-500'
                            : 'bg-slate-950/50 border-white/5 hover:border-white/15'
                        }`}
                      >
                        <input
                          type="radio"
                          name="targetState"
                          value={target}
                          checked={isSelected}
                          onChange={() => setSelectedTargetState(target)}
                          className="mt-1 text-indigo-500 focus:ring-indigo-500"
                        />
                        <div className="flex-1">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-semibold text-white">{actionTitle}</span>
                            <span
                              className={`text-[10px] px-2 py-0.5 rounded-md font-medium border ${targetConfig.bg} ${targetConfig.text} ${targetConfig.border}`}
                            >
                              {targetConfig.label}
                            </span>
                          </div>
                          <p className="text-xs text-slate-400 mt-0.5">{actionDesc}</p>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Advertencia para Cierre Definitivo */}
              {isClosing && (
                <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-300 text-xs flex items-start gap-2.5">
                  <AlertTriangle size={16} className="text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold">Atención: Cierre permanente</p>
                    <p className="text-amber-300/80 mt-0.5">
                      Una vez cerrado, el ticket no admitirá nuevas modificaciones ni reaperturas.
                    </p>
                  </div>
                </div>
              )}

              {/* Campo de Nota / Resolución / Motivo */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label htmlFor="modal-note-input" className="block text-xs font-semibold text-slate-300 uppercase tracking-wider">
                    {isResolving
                      ? 'Resolución Técnica (Obligatoria)'
                      : isReopening
                      ? 'Motivo de Reapertura (Obligatorio)'
                      : 'Nota u Observación Forense (Opcional)'}
                  </label>
                  {isResolving && (
                    <span className="text-[11px] text-amber-400 font-medium">Requerido (mín. 5 chars)</span>
                  )}
                </div>

                <textarea
                  id="modal-note-input"
                  rows={4}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder={
                    isResolving
                      ? 'Detalle exhaustivo de la resolución brindada al usuario (ej. Reembolso procesado mediante comprobante REC-01)...'
                      : isReopening
                      ? 'Describa el motivo por el cual se reabre el ticket (ej. Pasajero reporta persistencia del cobro indebido)...'
                      : 'Observaciones internas del operador sobre las acciones tomadas...'
                  }
                  className="w-full bg-slate-950/80 border border-white/10 rounded-xl p-3 text-xs sm:text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 focus:border-indigo-500 transition-colors"
                />

                <div className="flex justify-between items-center text-[11px] text-slate-500 pt-1">
                  <span>
                    {isResolving && isResolutionMissing ? (
                      <span className="text-rose-400">Ingrese al menos 5 caracteres</span>
                    ) : (
                      'Quedará asentado en el historial de auditoría'
                    )}
                  </span>
                  <span>{note.length} caracteres</span>
                </div>
              </div>

              {/* Nota de Arquitectura M8 */}
              <div className="p-3 rounded-xl bg-indigo-950/30 border border-indigo-500/15 text-[11px] text-indigo-300/90 flex items-start gap-2">
                <Info size={14} className="text-indigo-400 shrink-0 mt-0.5" />
                <p className="leading-relaxed">
                  <strong>Auditoría Inmutable:</strong> Las respuestas y notas forenses en M8 se asocian directamente a las transiciones de estado para garantizar la trazabilidad exigida por el consorcio.
                </p>
              </div>
            </>
          )}

          {/* Botones de acción */}
          <div className="flex items-center justify-end gap-3 pt-4 border-t border-white/10">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="px-4 py-2.5 rounded-xl border border-white/10 bg-slate-800/60 hover:bg-slate-800 text-xs sm:text-sm text-slate-300 font-medium transition-colors disabled:opacity-50"
            >
              Cancelar
            </button>
            {!isTerminalClosed && (
              <button
                type="submit"
                disabled={isSubmitting || !selectedTargetState || isResolutionMissing || isReopenMotiveMissing}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 active:scale-95 text-xs sm:text-sm text-white font-semibold shadow-lg shadow-indigo-600/30 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isSubmitting ? (
                  <>
                    <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    <span>Guardando...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle size={16} />
                    <span>Aplicar Transición</span>
                  </>
                )}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};
