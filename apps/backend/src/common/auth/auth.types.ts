export const CONTRACT_ROLES = ['CLIENTE', 'CONDUCTOR', 'OPERADOR', 'SERVICIO'] as const;

export type AppRole = (typeof CONTRACT_ROLES)[number];

/**
 * Roles de servicio del realm `ds-2026-realm` de la cátedra que corresponden a los módulos
 * que, según el contrato de M8, le avisan o le consultan con el rol SERVICIO:
 * M5 (solicitud-be), M6 (viajes-be), M7 (tarifas-be) y M9 (reservas-be), más la cuenta
 * del propio M8 (notificaciones-be).
 * Otros roles `*-be` (clientes, conductores, ubicación) NO se elevan a SERVICIO.
 */
export const DEFAULT_SERVICE_ROLE_ALIASES = [
  'SOLICITUD-BE',
  'VIAJES-BE',
  'TARIFAS-BE',
  'RESERVAS-BE',
  'NOTIFICACIONES-BE',
];

export interface AuthenticatedIdentity {
  authenticated: true;
  sub: string;
  roles: string[];
  /**
   * Rol principal (primer rol del contrato encontrado) para compatibilidad
   * con lógica existente de trazabilidad y ownership.
   */
  rol?: string;
  /**
   * Email del propio usuario según el claim estándar `email` del token verificado
   * (solo se usa para la agenda de contactos de M8; nunca se registra en logs).
   */
  email?: string;
  azp?: string;
  iss?: string;
  aud?: string | string[];
}

export interface JwtAuthConfig {
  jwksUri?: string;
  issuer?: string | string[];
  audience?: string | string[];
  /**
   * Clientes emisores admitidos (claim `azp`). Se usa cuando el realm no emite `aud`
   * (como el realm ds-2026-realm): con AUTH_JWKS_URI hace falta audiencia o esta lista.
   */
  authorizedParties?: string[];
  algorithms: string[];
  keycloakClientIds: string[];
  /**
   * Roles de cuenta de servicio del realm que equivalen a SERVICIO en el contrato de M8
   * (en el realm de la cátedra cada módulo trae su propio rol `*-be`).
   */
  serviceRoleAliases: string[];
  jwksCacheMaxAgeMs: number;
  jwksTimeoutMs: number;
  clockToleranceSeconds: number;
  nodeEnv: string;
}
