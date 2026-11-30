import { check, sleep } from 'k6';
import { SharedArray } from 'k6/data';
import exec from 'k6/execution';
import http from 'k6/http';
import { Rate } from 'k6/metrics';
import { baseUrl, inPlateau, recordPlateau, requestOptions } from './performance.js';
export { options } from './performance.js';

function required(name) {
  const value = __ENV[name]?.trim();
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

const clientPool = new SharedArray('mixed trip clients', () => {
  if (__ENV.K6_CLIENT_POOL === undefined) {
    return [{ clientId: required('CLIENT_ID'), token: required('K6_QR_TOKEN') }];
  }
  let pool;
  try {
    pool = JSON.parse(__ENV.K6_CLIENT_POOL);
  } catch {
    // Do not include credential input in the error.
  }
  if (!Array.isArray(pool) || !pool.length || pool.some((client) =>
    typeof client?.clientId !== 'string' || !client.clientId.trim() ||
    typeof client?.token !== 'string' || !client.token.trim())) {
    throw new Error('K6_CLIENT_POOL must be a nonempty JSON array of clientId/token pairs.');
  }
  return pool.map((client) => ({ clientId: client.clientId.trim(), token: client.token.trim() }));
});
const serviceToken = required('K6_SERVICE_TOKEN');
const operatorToken = required('K6_NOTIFICATION_TOKEN');
const journeyCompleted = new Rate('journey_completed');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function request(name, path, token, expected, valid, payload, extraHeaders) {
  const headers = { Authorization: `Bearer ${token}`, ...extraHeaders };
  if (payload !== undefined) headers['Content-Type'] = 'application/json';
  const params = { ...requestOptions(expected), headers, tags: { name }, responseType: 'text' };
  const url = `${baseUrl}${path}`;
  const startedInPlateau = inPlateau();
  const response = payload === undefined
    ? http.get(url, params)
    : http.post(url, JSON.stringify(payload), params);
  recordPlateau(response, expected, startedInPlateau);
  if (!check(response, { [`${name} returns ${expected}`]: (r) => r.status === expected })) return null;
  let body = null;
  try {
    body = JSON.parse(response.body);
  } catch {
    // Report malformed JSON as a failed body check.
  }
  return check(body, { [`${name} returns the expected body`]: valid }) ? body : null;
}

function hasTripReference(body, viajeId) {
  return body?.referencia?.tipo === 'VIAJE' && body.referencia.id === viajeId;
}

export default function () {
  let completed = false;
  try {
    const { clientId, token: clientToken } = clientPool[(exec.vu.idInTest - 1) % clientPool.length];
    const viajeId = crypto.randomUUID();
    const qr = request('POST /api/v1/viajes/{viajeId}/qr', `/api/v1/viajes/${viajeId}/qr`, clientToken, 201,
      (body) => body?.viajeId === viajeId && typeof body.token === 'string' && body.token.trim().length > 0,
      { clienteId: clientId, validezSegundos: 30 });
    if (!qr) return;

    const validation = request('POST /api/v1/qr/validaciones', '/api/v1/qr/validaciones', serviceToken, 200,
      (body) => body?.valido === true && body.viajeId === viajeId,
      { token: qr.token, viajeId });
    if (!validation) return;

    const notification = request('POST /api/v1/notificaciones', '/api/v1/notificaciones', operatorToken, 202,
      (body) => hasTripReference(body, viajeId) && typeof body.notificacionId === 'string' && uuid.test(body.notificacionId),
      {
        destinatarioId: clientId,
        recipient: `k6+${viajeId}@example.invalid`,
        rol: 'CLIENTE',
        canal: 'EMAIL',
        asunto: 'QR validado',
        mensaje: 'Se validó el QR de tu viaje.',
        referencia: { tipo: 'VIAJE', id: viajeId },
      }, { 'Idempotency-Key': crypto.randomUUID() });
    if (!notification) return;

    const { notificacionId } = notification;
    const detail = request('GET /api/v1/notificaciones/{notificacionId}', `/api/v1/notificaciones/${notificacionId}`, operatorToken, 200,
      (body) => body?.notificacionId === notificacionId && hasTripReference(body, viajeId));
    completed = detail !== null;
  } finally {
    journeyCompleted.add(completed);
    sleep(1);
  }
}
