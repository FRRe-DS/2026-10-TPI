import React from 'react';
import { Filter, RefreshCw, Search, X } from 'lucide-react';
import type { TicketFilterState, TicketStatusFilter } from '../types';

interface TicketFiltersProps {
  filters: TicketFilterState;
  onChange: (filters: Partial<TicketFilterState>) => void;
  onRefresh: () => void;
  loading: boolean;
  totalElementos: number;
  onOpenCreateModal?: () => void;
}

export const TicketFilters: React.FC<TicketFiltersProps> = ({
  filters,
  onChange,
  onRefresh,
  loading,
  totalElementos,
  onOpenCreateModal,
}) => {
  const hasActiveFilters =
    filters.estado !== 'TODOS' || Boolean(filters.referenciaId && filters.referenciaId.trim().length > 0);

  const handleStatusChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    onChange({ estado: e.target.value as TicketStatusFilter, page: 0 });
  };

  const handleRefChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    onChange({ referenciaId: e.target.value, page: 0 });
  };

  const handleClearFilters = () => {
    onChange({ estado: 'TODOS', referenciaId: '', page: 0 });
  };

  return (
    <div className="bg-slate-900/60 backdrop-blur-md border border-white/10 rounded-2xl p-4 sm:p-5 shadow-xl mb-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        {/* Título y conteo */}
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-indigo-500/10 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
            <Filter size={18} />
          </div>
          <div>
            <h2 className="text-base sm:text-lg font-semibold text-white tracking-tight">
              Tickets de Soporte
            </h2>
            <p className="text-xs text-slate-400">
              {loading ? (
                <span>Actualizando lista...</span>
              ) : (
                <span>
                  {totalElementos} {totalElementos === 1 ? 'ticket encontrado' : 'tickets encontrados'}
                </span>
              )}
            </p>
          </div>
        </div>

        {/* Controles de Filtros */}
        <div className="flex flex-wrap items-center gap-2.5 sm:gap-3 w-full sm:w-auto">
          {/* Selector de Estado */}
          <div className="relative w-full sm:w-auto sm:min-w-[160px] flex-1 sm:flex-initial">
            <select
              aria-label="Filtrar por estado"
              value={filters.estado}
              onChange={handleStatusChange}
              className="w-full bg-slate-950/80 border border-white/10 text-slate-200 text-xs sm:text-sm rounded-xl px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 focus:border-indigo-500 transition-colors cursor-pointer appearance-none pr-8"
            >
              <option value="TODOS">Todos los estados</option>
              <option value="ABIERTO">Abierto (ABIERTO)</option>
              <option value="EN_REVISION">En Revisión (EN_REVISION)</option>
              <option value="RESUELTO">Resuelto (RESUELTO)</option>
              <option value="CERRADO">Cerrado (CERRADO)</option>
            </select>
            <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center px-2.5 text-slate-400">
              <svg className="w-4 h-4 fill-current" viewBox="0 0 20 20">
                <path d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z" />
              </svg>
            </div>
          </div>

          {/* Búsqueda por Referencia */}
          <div className="relative w-full sm:w-auto sm:min-w-[180px] flex-1 sm:flex-initial">
            <input
              type="text"
              aria-label="Buscar por ID de referencia"
              placeholder="Ref ID (ej. trip-101)..."
              value={filters.referenciaId}
              onChange={handleRefChange}
              className="w-full bg-slate-950/80 border border-white/10 text-slate-200 text-xs sm:text-sm rounded-xl pl-9 pr-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 focus:border-indigo-500 placeholder-slate-500 transition-colors"
            />
            <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
              <Search size={14} />
            </div>
          </div>

          {/* Botón Limpiar Filtros */}
          {hasActiveFilters && (
            <button
              type="button"
              onClick={handleClearFilters}
              title="Limpiar filtros"
              className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl border border-white/10 bg-slate-800/60 hover:bg-slate-800 text-xs text-slate-300 transition-colors"
            >
              <X size={14} />
              <span className="hidden sm:inline">Limpiar</span>
            </button>
          )}

          {/* Botón Refrescar */}
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            aria-label="Actualizar listado de tickets"
            title="Actualizar listado"
            className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl border border-indigo-500/30 bg-indigo-600/20 hover:bg-indigo-600/30 active:scale-95 text-xs sm:text-sm font-medium text-indigo-300 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            <span className="hidden sm:inline">Refrescar</span>
          </button>

          {/* Botón Crear Ticket */}
          {onOpenCreateModal && (
            <button
              type="button"
              onClick={onOpenCreateModal}
              title="Abrir nuevo ticket de soporte"
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 active:scale-95 text-xs sm:text-sm font-semibold text-white shadow-lg shadow-indigo-600/30 transition-all"
            >
              <span>+ Nuevo</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
