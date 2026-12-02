#!/usr/bin/env node
/**
 * Recorrido completo de un viaje entre el M6 real (Grupo 12) y M8 (Grupo 10),
 * con tokens reales del Keycloak compartido (M1). Sirve como guion de la presentación.
 *
 *   node integracion/m6-grupo12/demo.mjs
 *
 * Pasos:
 *  1. El cliente y el conductor usan la app de M8 con su token (M8 recuerda su email).
 *  2. M5 (cuenta de servicio grupo-13) crea el viaje en M6.
 *  3. El conductor marca su llegada en M6  → M6 publica DriverArrived  → M8 avisa.
 *  4. El cliente genera su QR en M8 (RF-8.3).
 *  5. El conductor inicia el viaje en M6 con ese QR → M6 lo valida contra M8 → TripStarted.
 *  6. Un segundo intento con el mismo QR es rechazado (QR de un solo uso).
 *  7. El conductor finaliza el viaje → TripCompleted → M8 avisa el fin del viaje.
 *  8. Verificación en M8 (notificaciones e intentos) y en Mailpit (correos reales).
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const KEYCLOAK = (process.env.KEYCLOAK_URL ?? 'http://localhost:8081').replace(/\/$/, '');
const M6 = (process.env.M6_URL ?? 'http://localhost:3006').replace(/\/$/, '');
const M8 = (process.env.M8_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const MAILPIT = (process.env.MAILPIT_URL ?? 'http://localhost:8025').replace(/\/$/, '');
const TOKEN_URL = `${KEYCLOAK}/realms/ds-2026-realm/protocol/openid-connect/token`;

// Usuarios de desarrollo del realm del Grupo 12 (IDs fijos).
const CLIENTE = { username: 'cliente1', id: 'c1e00000-0000-4000-8000-000000000001', email: 'cliente1@ejemplo.test' };
const CONDUCTOR = { username: 'conductor1', id: 'c0d00000-0000-4000-8000-000000000001', email: 'conductor1@ejemplo.test' };
const OPERADOR = { username: 'operador1' };

const realm = JSON.parse(
  readFileSync(join(HERE, '.m6-repo/keycloak/realm-config/ds-2026-realm.json'), 'utf8'),
);
const clientSecret = (clientId) => realm.clients.find((c) => c.clientId === clientId)?.secret;

let passed = 0;
let failed = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function check(name, ok, detail = '') {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`   ${ok ? '✔' : '✘'} ${name}${detail ? `  — ${detail}` : ''}`);
  return ok;
}

function step(title) {
  console.log(`\n▶ ${title}`);
}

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

const personToken = (user) =>
  token({
    grant_type: 'password',
    client_id: 'm6-desarrollo',
    username: user.username,
    password: `${user.username}-contrasena-de-desarrollo`,
  });

const serviceToken = (clientId) =>
  token({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret(clientId) });

async function call(base, method, path, { bearer, body, headers = {} } = {}) {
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
  return { status: res.status, data, headers: res.headers };
}

function claims(jwt) {
  return JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));
}

async function mailsTo(address) {
  const res = await call(MAILPIT, 'GET', `/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`);
  return res.data?.messages ?? [];
}

console.log(`Integración M6 (Grupo 12) ↔ M8 (Grupo 10)\n  Keycloak ${KEYCLOAK}\n  M6       ${M6}\n  M8       ${M8}`);

try {
  step('0. Tokens reales emitidos por el Keycloak compartido (M1)');
  const clienteJwt = await personToken(CLIENTE);
  const conductorJwt = await personToken(CONDUCTOR);
  const operadorJwt = await personToken(OPERADOR);
  const m5Jwt = await serviceToken('grupo-13');
  check('cliente1, conductor1 y operador1 obtuvieron su token', Boolean(clienteJwt && conductorJwt && operadorJwt));
  check('El token de persona trae el claim email', claims(clienteJwt).email === CLIENTE.email, claims(clienteJwt).email ?? 'sin email');
  check('M5 (grupo-13) obtuvo su token de servicio', Boolean(m5Jwt), (claims(m5Jwt).roles ?? []).join(', '));

  step('1. El cliente y el conductor usan la app de M8 (M8 recuerda su contacto)');
  const mailsClienteAntes = (await mailsTo(CLIENTE.email)).length;
  const mailsConductorAntes = (await mailsTo(CONDUCTOR.email)).length;
  for (const [nombre, jwt] of [['cliente1', clienteJwt], ['conductor1', conductorJwt]]) {
    const res = await call(M8, 'GET', '/api/v1/tickets?page=0&size=1', { bearer: jwt });
    check(`${nombre} → GET M8 /tickets`, res.status === 200, `HTTP ${res.status}`);
  }

  step('2. M5 crea el viaje en M6 (POST /api/v1/trips)');
  const created = await call(M6, 'POST', '/api/v1/trips', {
    bearer: m5Jwt,
    headers: { 'X-Correlation-Id': `demo-${Date.now()}` },
    body: {
      requestId: randomUUID(),
      clientId: CLIENTE.id,
      driverId: CONDUCTOR.id,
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
  const tripId = created.data?.tripId ?? created.data?.id;
  if (!check('Viaje creado en PENDING_ARRIVAL', created.status === 201 && Boolean(tripId), `HTTP ${created.status} ${tripId ?? JSON.stringify(created.data)}`)) {
    throw new Error('No se pudo crear el viaje en M6');
  }
  console.log(`   viajeId = ${tripId}`);

  step('3. El conductor llega (M6 publica DriverArrived en m6.events)');
  const arrived = await call(M6, 'POST', `/api/v1/trips/${tripId}/arrived`, { bearer: conductorJwt, body: {} });
  check('M6 → DRIVER_ARRIVED', arrived.status === 200, `HTTP ${arrived.status} ${arrived.data?.state ?? ''}`);

  step('4. El cliente genera su QR en M8 (POST /api/v1/viajes/{viajeId}/qr)');
  const qr = await call(M8, 'POST', `/api/v1/viajes/${tripId}/qr`, {
    bearer: clienteJwt,
    headers: { 'Idempotency-Key': randomUUID() },
    body: { clienteId: CLIENTE.id, validezSegundos: 300 },
  });
  const qrToken = qr.data?.token;
  check('QR vigente generado por M8', qr.status === 201 && Boolean(qrToken), `HTTP ${qr.status}`);

  step('5. El conductor inicia el viaje en M6 con el QR (M6 lo valida contra M8)');
  const started = await call(M6, 'POST', `/api/v1/trips/${tripId}/start`, {
    bearer: conductorJwt,
    body: { verificationToken: qrToken },
  });
  check('M6 → IN_PROGRESS tras validar el QR en M8', started.status === 200, `HTTP ${started.status} ${started.data?.state ?? JSON.stringify(started.data)}`);

  step('6. Reutilizar el mismo QR (un solo uso, RF-8.3)');
  const reuse = await call(M8, 'POST', '/api/v1/qr/validaciones', {
    bearer: await serviceToken('grupo-12'),
    headers: { 'Idempotency-Key': randomUUID() },
    body: { token: qrToken, viajeId: tripId },
  });
  check('M8 rechaza el QR ya usado con 409 /errores/qr-usado', reuse.status === 409 && String(reuse.data?.type).includes('qr-usado'), `HTTP ${reuse.status} ${reuse.data?.type ?? ''}`);

  step('7. El conductor finaliza el viaje (M6 publica TripCompleted)');
  const completed = await call(M6, 'POST', `/api/v1/trips/${tripId}/complete`, {
    bearer: conductorJwt,
    body: { distanceKm: 6.4, finalLatitude: -27.4692, finalLongitude: -58.8306 },
  });
  check('M6 → COMPLETED', completed.status === 200, `HTTP ${completed.status} ${completed.data?.state ?? ''}`);

  step('8. Verificación en M8 y en Mailpit');
  await sleep(4000);
  const notifs = await call(M8, 'GET', `/api/v1/notificaciones?referenciaId=${tripId}&size=50`, { bearer: operadorJwt });
  check('operador1 (token real) consulta las notificaciones del viaje', notifs.status === 200, `HTTP ${notifs.status}`);
  const lista = notifs.data?.items ?? notifs.data?.elementos ?? [];
  const quien = (n) => (n.destinatarioId === CLIENTE.id ? 'cliente' : n.destinatarioId === CONDUCTOR.id ? 'conductor' : n.destinatarioId);
  lista.forEach((n) => console.log(`     · ${n.asunto} → ${quien(n)}: ${n.estado}`));
  const hitos = [
    ['Llegada del conductor (DriverArrived)', /llegó/i],
    ['Inicio del viaje (TripStarted)', /comenzó/i],
    ['Fin del viaje (TripCompleted)', /finalizado/i],
  ];
  for (const [nombre, patron] of hitos) {
    const delHito = lista.filter((n) => patron.test(n.asunto ?? ''));
    const destinatarios = new Set(delHito.map(quien));
    check(
      `${nombre}: aviso ENVIADO a cliente y conductor`,
      destinatarios.has('cliente') && destinatarios.has('conductor') && delHito.every((n) => n.estado === 'ENVIADA'),
      delHito.map((n) => `${quien(n)} ${n.estado}`).join(', ') || 'sin avisos',
    );
  }
  const mailsCliente = (await mailsTo(CLIENTE.email)).length - mailsClienteAntes;
  const mailsConductor = (await mailsTo(CONDUCTOR.email)).length - mailsConductorAntes;
  check('Mailpit: correos nuevos para cliente1', mailsCliente >= 3, `${mailsCliente} nuevo(s)`);
  check('Mailpit: correos nuevos para conductor1', mailsConductor >= 3, `${mailsConductor} nuevo(s)`);

  const history = await call(M6, 'GET', `/api/v1/trips/${tripId}/history`, { bearer: operadorJwt });
  const estados = (history.data?.transitions ?? []).map((t) => t.to);
  check(
    'Historial de M6 con todas las transiciones',
    history.status === 200 && estados.join(',') === 'PENDING_ARRIVAL,DRIVER_ARRIVED,IN_PROGRESS,COMPLETED',
    estados.join(' → '),
  );
} catch (error) {
  check('Recorrido interrumpido', false, error instanceof Error ? error.message : String(error));
}

console.log(`\nResultado: ${passed} OK, ${failed} con error`);
process.exit(failed === 0 ? 0 : 1);
