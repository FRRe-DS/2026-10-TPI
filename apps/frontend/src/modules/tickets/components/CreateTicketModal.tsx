import React, { useState, useEffect } from 'react';
import { X, Send, AlertTriangle, LifeBuoy } from 'lucide-react';
import {
  createTicket,
  createTicketIdempotencyKey,
  TicketApiError,
  TICKET_DESCRIPTION_MAX_LENGTH,
  TICKET_TITLE_MAX_LENGTH,
} from '../ticketService';
import type { TicketCreatorRole, TicketReferenceType, UnifiedTicket } from '../types';

/** Usuarios de desarrollo alineados con el realm de Keycloak del consorcio (M6 / Grupo 12). */
const DEFAULT_USER_BY_ROLE: Record<TicketCreatorRole, string> = {
  CLIENTE: 'c1e00000-0000-4000-8000-000000000001',
  CONDUCTOR: 'c0d00000-0000-4000-8000-000000000001',
};

const fieldClass =
  'w-full bg-slate-950/80 border border-white/10 text-slate-200 text-xs sm:text-sm rounded-xl px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 focus:border-indigo-500 placeholder-slate-500';
const labelClass = 'block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-1.5';

interface CreateTicketModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (created: UnifiedTicket) => void;
  apiBase: string;
}

export const CreateTicketModal: React.FC<CreateTicketModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  apiBase,
}) => {
  const [referenciaTipo, setReferenciaTipo] = useState<TicketReferenceType>('VIAJE');
  const [referenciaId, setReferenciaId] = useState<string>('');
  const [titulo, setTitulo] = useState<string>('');
  const [descripcion, setDescripcion] = useState<string>('');
  const [rol, setRol] = useState<TicketCreatorRole>('CLIENTE');
  const [usuarioId, setUsuarioId] = useState<string>(DEFAULT_USER_BY_ROLE.CLIENTE);
  // Se conserva entre reintentos del mismo formulario y se renueva al abrirlo.
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => createTicketIdempotencyKey());
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setReferenciaTipo('VIAJE');
      setReferenciaId(createTicketIdempotencyKey());
      setTitulo('');
      setDescripcion('');
      setRol('CLIENTE');
      setUsuarioId(DEFAULT_USER_BY_ROLE.CLIENTE);
      setIdempotencyKey(createTicketIdempotencyKey());
      setErrorMessage(null);
    }
  }, [isOpen]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen && !isSubmitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isSubmitting, onClose]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (!referenciaId.trim() || !titulo.trim() || !descripcion.trim() || !usuarioId.trim()) {
      setErrorMessage('Todos los campos son obligatorios.');
      return;
    }

    if (titulo.trim().length < 5) {
      setErrorMessage('El asunto debe tener al menos 5 caracteres.');
      return;
    }

    if (descripcion.trim().length < 10) {
      setErrorMessage('La descripción debe tener al menos 10 caracteres.');
      return;
    }

    setIsSubmitting(true);
    try {
      const created = await createTicket(apiBase, {
        referenciaTipo,
        referenciaId: referenciaId.trim(),
        titulo: titulo.trim(),
        descripcion: descripcion.trim(),
        usuarioId: usuarioId.trim(),
        rol,
        idempotencyKey,
      });
      onSuccess(created);
      onClose();
    } catch (err) {
      if (err instanceof TicketApiError) {
        setErrorMessage(err.message);
      } else {
        setErrorMessage('Error inesperado al crear el ticket.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-create-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm overflow-y-auto"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isSubmitting) {
          onClose();
        }
      }}
    >
      <div className="relative w-full max-w-lg bg-slate-900 border border-white/10 rounded-2xl shadow-2xl overflow-hidden my-8">
        <div className="px-6 py-5 border-b border-white/10 flex items-center justify-between bg-slate-950/50">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-500/10 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
              <LifeBuoy size={20} />
            </div>
            <div>
              <h3 id="modal-create-title" className="text-base sm:text-lg font-semibold text-white">
                Abrir Nuevo Ticket
              </h3>
              <p className="text-xs text-slate-400">Registrar consulta o reclamo operativo (RF-8.7)</p>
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

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {errorMessage && (
            <div role="alert" className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-300 text-xs flex items-start gap-2.5">
              <AlertTriangle size={16} className="text-rose-400 shrink-0 mt-0.5" />
              <div className="flex-1 font-medium">{errorMessage}</div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label htmlFor="ticket-ref-type" className={labelClass}>
                Tipo de Referencia
              </label>
              <select
                id="ticket-ref-type"
                value={referenciaTipo}
                onChange={(e) => setReferenciaTipo(e.target.value as TicketReferenceType)}
                className={`${fieldClass} cursor-pointer`}
              >
                <option value="VIAJE">Viaje (M6)</option>
                <option value="RESERVA">Reserva (M9)</option>
                <option value="PAGO">Pago (M7)</option>
              </select>
            </div>

            <div>
              <label htmlFor="ticket-ref-id" className={labelClass}>
                ID de Referencia
              </label>
              <input
                id="ticket-ref-id"
                type="text"
                required
                maxLength={100}
                placeholder="UUID del viaje, reserva o pago"
                value={referenciaId}
                onChange={(e) => setReferenciaId(e.target.value)}
                className={`${fieldClass} font-mono`}
              />
            </div>
          </div>

          <div>
            <label htmlFor="ticket-title" className={labelClass}>
              Asunto / Título (5 a {TICKET_TITLE_MAX_LENGTH} caracteres)
            </label>
            <input
              id="ticket-title"
              type="text"
              required
              minLength={5}
              maxLength={TICKET_TITLE_MAX_LENGTH}
              placeholder="Resumen claro del problema..."
              value={titulo}
              onChange={(e) => setTitulo(e.target.value)}
              className={fieldClass}
            />
          </div>

          <div>
            <label htmlFor="ticket-description" className={labelClass}>
              Descripción Completa (10 a {TICKET_DESCRIPTION_MAX_LENGTH} caracteres)
            </label>
            <textarea
              id="ticket-description"
              rows={3}
              required
              minLength={10}
              maxLength={TICKET_DESCRIPTION_MAX_LENGTH}
              placeholder="Describa en detalle la incidencia o consulta..."
              value={descripcion}
              onChange={(e) => setDescripcion(e.target.value)}
              className="w-full bg-slate-950/80 border border-white/10 text-slate-200 text-xs sm:text-sm rounded-xl p-3 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 focus:border-indigo-500 placeholder-slate-500"
            />
          </div>

          <fieldset className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <legend className="sr-only">Usuario que reporta el ticket</legend>
            <div>
              <label htmlFor="ticket-role" className={labelClass}>
                Reporta como
              </label>
              <select
                id="ticket-role"
                value={rol}
                onChange={(e) => {
                  const nextRol = e.target.value as TicketCreatorRole;
                  setRol(nextRol);
                  setUsuarioId(DEFAULT_USER_BY_ROLE[nextRol]);
                }}
                className={`${fieldClass} cursor-pointer`}
              >
                <option value="CLIENTE">Cliente</option>
                <option value="CONDUCTOR">Conductor</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="ticket-user" className={labelClass}>
                ID del usuario (sub del JWT)
              </label>
              <input
                id="ticket-user"
                type="text"
                required
                maxLength={100}
                value={usuarioId}
                onChange={(e) => setUsuarioId(e.target.value)}
                aria-describedby="ticket-user-help"
                className={`${fieldClass} font-mono`}
              />
            </div>
            <p id="ticket-user-help" className="sm:col-span-3 text-[11px] text-slate-400 leading-relaxed">
              POST /api/v1/tickets sólo admite CLIENTE o CONDUCTOR y toma el autor del JWT. En desarrollo se
              emite un token local con este usuario; con un JWT manual de Keycloak se usa ese token.
            </p>
          </fieldset>

          <div className="flex items-center justify-end gap-3 pt-4 border-t border-white/10">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="px-4 py-2.5 rounded-xl border border-white/10 bg-slate-800/60 hover:bg-slate-800 text-xs sm:text-sm text-slate-300 font-medium transition-colors disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 active:scale-95 text-xs sm:text-sm text-white font-semibold shadow-lg shadow-indigo-600/30 transition-all disabled:opacity-50"
            >
              {isSubmitting ? (
                <>
                  <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  <span>Creando...</span>
                </>
              ) : (
                <>
                  <Send size={15} />
                  <span>Abrir Ticket</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
