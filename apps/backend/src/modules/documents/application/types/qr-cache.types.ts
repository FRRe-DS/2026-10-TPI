export type CachedQrEstado = 'VIGENTE' | 'REEMPLAZADO';

export interface CachedQrPayload {
  token: string;
  tripId: string;
  passengerId: string;
  expiresAt: string;
  isUsed: boolean;
  estado?: CachedQrEstado;
}
