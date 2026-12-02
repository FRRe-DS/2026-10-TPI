/**
 * Utilidades compartidas por demo.mjs y preparar-presentacion.mjs:
 * tokens reales del Keycloak compartido, llamadas HTTP y el recorrido de un viaje en M6.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = dirname(fileURLToPath(import.meta.url));
const trim = (url) => url.replace(/\/$/, '');
export const KEYCLOAK = trim(process.env.KEYCLOAK_URL ?? 'http://localhost:8081');
export const M6 = trim(process.env.M6_URL ?? 'http://localhost:3006');
export const M8 = trim(process.env.M8_URL ?? 'http://localhost:3000');
export const MAILPIT = trim(process.env.MAILPIT_URL ?? 'http://localhost:8025');
const TOKEN_URL = `${KEYCLOAK}/realms/ds-2026-realm/protocol/openid-connect/token`;

// Usuarios de desarrollo del realm del Grupo 12 (IDs fijos).
export const CLIENTE = { username: 'cliente1', id: 'c1e00000-0000-4000-8000-000000000001', email: 'cliente1@ejemplo.test' };
export const CONDUCTOR = { username: 'conductor1', id: 'c0d00000-0000-4000-8000-000000000001', email: 'conductor1@ejemplo.test' };
export const OPERADOR = { username: 'operador1' };

// Cuentas de servicio del realm (rol de servicio entre paréntesis).
export const CUENTAS = {
  M5: 'grupo-13', // solicitud-be
  M6: 'grupo-12', // viajes-be
  M7: 'grupo-06', // tarifas-be
  M9: 'grupo-09', // reservas-be
};

let realm;
function clientSecret(clientId) {
  realm ??= JSON.parse(readFileSync(join(HERE, '.m6-repo/keycloak/realm-config/ds-2026-realm.json'), 'utf8'));
  return realm.clients.find((c) => c.clientId === clientId)?.secret;
}

// ─── Resultado de los chequeos ────────────────────────────────────────────────
export const resultado = { ok: 0, error: 0 };

export function check(name, ok, detail = '') {
  if (ok) resultado.ok += 1;
  else resultado.error += 1;
  console.log(`   ${ok ? '✔' : '✘'} ${name}${detail ? `  — ${detail}` : ''}`);
  return ok;
}

export function terminar() {
  console.log(`\nResultado: ${resultado.ok} OK, ${resultado.error} con error`);
  process.exit(resultado.error === 0 ? 0 : 1);
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ─── Tokens ───────────────────────────────────────────────────────────────────
async function token(form) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form),
    signal: AbortSignal.timeout(10_000),
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(`Keycloak no emitió el token (${res.status}): ${JSON.stringify(data)}`);
  }
  return data.access_token;
}

export const personToken = (user) =>
  token({
    grant_type: 'password',
    client_id: 'm6-desarrollo',
    username: user.username,
    password: `${user.username}-contrasena-de-desarrollo`,
  });

export const serviceToken = (clientId) =>
  token({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret(clientId) });

export function claims(jwt) {
  return JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));
}

// ─── HTTP ─────────────────────────────────────────────────────────────────────
export async function call(base, method, path, { bearer, body, headers = {} } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

export const items = (data) => data?.items ?? data?.elementos ?? data?.content ?? [];

/** Cantidad de correos en Mailpit para una dirección (total, no solo la primera página). */
export async function mailsTo(address) {
  const res = await call(MAILPIT, 'GET', `/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}&limit=1`);
  return res.data?.messages_count ?? 0;
}

/** Espera a que Keycloak, M8 y M6 respondan. */
export async function esperarServicios() {
  const servicios = [
    ['Keycloak', `${KEYCLOAK}/realms/ds-2026-realm/.well-known/openid-configuration`],
    ['M8', `${M8}/api/v1/health`],
    ['M6', `${M6}/health`],
  ];
  for (const [nombre, url] of servicios) {
    let ok = false;
    for (let i = 0; i < 30 && !ok; i++) {
      ok = await fetch(url, { signal: AbortSignal.timeout(3000) }).then((r) => r.ok).catch(() => false);
      if (!ok) await sleep(2000);
    }
    if (!ok) throw new Error(`${nombre} no responde en ${url}. ¿Corriste node integracion/m6-grupo12/levantar.mjs?`);
  }
}

// ─── Viaje en M6 ──────────────────────────────────────────────────────────────
/** M5 crea un viaje en M6 (POST /api/v1/trips) y devuelve su tripId. */
export async function crearViaje(m5Jwt, { clientId = CLIENTE.id, driverId = CONDUCTOR.id } = {}) {
  const res = await call(M6, 'POST', '/api/v1/trips', {
    bearer: m5Jwt,
    headers: { 'X-Correlation-Id': `presentacion-${Date.now()}` },
    body: {
      requestId: randomUUID(),
      clientId,
      driverId,
      vehicleId: randomUUID(),
      vehicleType: 'AUTO',
      originLatitude: -27.4511,
      originLongitude: -58.9867,
      destinationLatitude: -27.4692,
      destinationLongitude: -58.8306,
      originAddress: 'UTN FRRe, French 414',
      destinationAddress: 'Costanera de Corrientes',
    },
  });
  return { ...res, tripId: res.data?.tripId ?? res.data?.id };
}

export const llegar = (conductorJwt, tripId) =>
  call(M6, 'POST', `/api/v1/trips/${tripId}/arrived`, { bearer: conductorJwt, body: {} });

export const generarQr = (clienteJwt, tripId) =>
  call(M8, 'POST', `/api/v1/viajes/${tripId}/qr`, {
    bearer: clienteJwt,
    headers: { 'Idempotency-Key': randomUUID() },
    body: { clienteId: CLIENTE.id, validezSegundos: 300 },
  });

export const iniciar = (conductorJwt, tripId, qrToken) =>
  call(M6, 'POST', `/api/v1/trips/${tripId}/start`, {
    bearer: conductorJwt,
    body: { verificationToken: qrToken },
  });

export const finalizar = (conductorJwt, tripId) =>
  call(M6, 'POST', `/api/v1/trips/${tripId}/complete`, {
    bearer: conductorJwt,
    body: { distanceKm: 6.4, finalLatitude: -27.4692, finalLongitude: -58.8306 },
  });

/** Evento coordinado hacia M8 (POST /api/v1/eventos) con el token de la cuenta del módulo. */
export const publicarEvento = (serviceJwt, evento) =>
  call(M8, 'POST', '/api/v1/eventos', {
    bearer: serviceJwt,
    body: { eventoId: randomUUID(), ocurridoEn: new Date().toISOString(), ...evento },
  });
