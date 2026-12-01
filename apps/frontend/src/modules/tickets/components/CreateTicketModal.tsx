import React, { useState, useEffect } from 'react';
import { X, Send, AlertTriangle, LifeBuoy } from 'lucide-react';
import { createTicket, TicketApiError } from '../ticketService';
import type { UnifiedTicket } from '../types';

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
  const [referenciaTipo, setReferenciaTipo] = useState<string>('VIAJE');
  const [referenciaId, setReferenciaId] = useState<string>('');
  const [titulo, setTitulo] = useState<string>('');
  const [descripcion, setDescripcion] = useState<string>('');
  const [usuarioId, setUsuarioId] = useState<string>('pasajero@movilidad.com');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setReferenciaTipo('VIAJE');
      setReferenciaId(`trip-demo-${Math.floor(1000 + Math.random() * 9000)}`);
      setTitulo('');
      setDescripcion('');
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

    if (!referenciaId.trim() || !titulo.trim() || !descripcion.trim()) {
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
        usuarioId: usuarioId.trim() || 'pasajero@movilidad.com',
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
            <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-300 text-xs flex items-start gap-2.5">
              <AlertTriangle size={16} className="text-rose-400 shrink-0 mt-0.5" />
              <div className="flex-1 font-medium">{errorMessage}</div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
                Tipo de Referencia
              </label>
              <select
                value={referenciaTipo}
                onChange={(e) => setReferenciaTipo(e.target.value)}
                className="w-full bg-slate-950/80 border border-white/10 text-slate-200 text-xs sm:text-sm rounded-xl px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 focus:border-indigo-500 cursor-pointer"
              >
                <option value="VIAJE">Viaje (M6)</option>
                <option value="RESERVA">Reserva (M9)</option>
                <option value="PAGO">Pago (M7)</option>
                <option value="OTRO">Otro / General</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
                ID de Referencia
              </label>
              <input
                type="text"
                required
                placeholder="ej. trip-demo-101"
                value={referenciaId}
                onChange={(e) => setReferenciaId(e.target.value)}
                className="w-full bg-slate-950/80 border border-white/10 text-slate-200 text-xs sm:text-sm rounded-xl px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 focus:border-indigo-500 font-mono placeholder-slate-500"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
              Asunto / Título (mínimo 5 letras)
            </label>
            <input
              type="text"
              required
              minLength={5}
              placeholder="Resumen claro del problema..."
              value={titulo}
              onChange={(e) => setTitulo(e.target.value)}
              className="w-full bg-slate-950/80 border border-white/10 text-slate-200 text-xs sm:text-sm rounded-xl px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 focus:border-indigo-500 placeholder-slate-500"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
              Descripción Completa (mínimo 10 letras)
            </label>
            <textarea
              rows={3}
              required
              minLength={10}
              placeholder="Describa en detalle la incidencia o consulta..."
              value={descripcion}
              onChange={(e) => setDescripcion(e.target.value)}
              className="w-full bg-slate-950/80 border border-white/10 text-slate-200 text-xs sm:text-sm rounded-xl p-3 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 focus:border-indigo-500 placeholder-slate-500"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
              Creado Por (Email o Identificador de Usuario)
            </label>
            <input
              type="text"
              required
              value={usuarioId}
              onChange={(e) => setUsuarioId(e.target.value)}
              className="w-full bg-slate-950/80 border border-white/10 text-slate-200 text-xs sm:text-sm rounded-xl px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 focus:border-indigo-500 font-mono placeholder-slate-500"
            />
          </div>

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
