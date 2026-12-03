import { check, sleep } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';
import { Counter, Rate, Trend } from 'k6/metrics';

function required(name) {
  const value = __ENV[name]?.trim();
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

function seconds(name, fallback) {
  const raw = __ENV[name];
  const value = raw !== undefined && raw.trim() !== '' ? Number(raw) : fallback;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer in seconds.`);
  }
  return value;
}

const rawVus = __ENV.PERF_VUS?.trim();
const vus = rawVus ? Number(rawVus) : null;
if (vus !== null && ![50, 100, 500, 1000].includes(vus)) {
  throw new Error('PERF_VUS must be 50, 100, 500, or 1000.');
}

const rampUp = vus === null ? 0 : seconds('PERF_RAMP_UP_SECONDS', 10);
const steady = vus === null ? 0 : seconds('PERF_STEADY_SECONDS', 45);
const rampDown = vus === null ? 0 : seconds('PERF_RAMP_DOWN_SECONDS', 10);

const baseUrl = (__ENV.BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const accessToken = required('ACCESS_TOKEN');
const operatorToken = required('OPERATOR_TOKEN');
const clientId = __ENV.CLIENT_ID?.trim() || 'k6-client';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const plateauRequests = new Counter('plateau_requests');
const plateauErrors = new Rate('plateau_errors');
const plateauLatency = new Trend('plateau_latency', true);
const journeyCompleted = new Rate('journey_completed');

const qrGenerationTotal = new Counter('qr_generation_total');
const qrGenerationSuccess = new Counter('qr_generation_success');
const notificationsTotal = new Counter('notifications_total');
const notificationsSuccess = new Counter('notifications_success');
const notificationsRetried = new Counter('notifications_retried');

export const options = {
  discardResponseBodies: true,
  systemTags: ['proto', 'subproto', 'status', 'method', 'name', 'group', 'check',
    'error', 'error_code', 'tls_version', 'scenario', 'service', 'expected_response'],
  ...(vus === null
    ? { thresholds: { checks: ['rate==1'] } }
    : {
        scenarios: {
          performance: {
            executor: 'ramping-vus',
            startVUs: 0,
            stages: [
              { duration: `${rampUp}s`, target: vus },
              { duration: `${steady}s`, target: vus },
              { duration: `${rampDown}s`, target: 0 },
            ],
            gracefulRampDown: '15s',
            gracefulStop: '15s',
          },
        },
        summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
      }),
};

function inPlateau() {
  if (vus === null) return false;
  const elapsed = Date.now() - exec.scenario.startTime;
  return elapsed >= rampUp * 1000 && elapsed < (rampUp + steady) * 1000;
}

function recordPlateau(response, expectedStatus, startedInPlateau) {
  if (!startedInPlateau) return;
  plateauRequests.add(1);
  plateauErrors.add(response.status !== expectedStatus);
  plateauLatency.add(response.timings.duration);
}

function request(name, path, expected, valid, payload, extraHeaders) {
  const headers = { Authorization: `Bearer ${accessToken}`, ...extraHeaders };
  if (payload !== undefined) headers['Content-Type'] = 'application/json';
  const params = {
    redirects: 0,
    responseCallback: http.expectedStatuses(expected),
    ...(vus === null ? {} : { timeout: '10s' }),
    headers,
    tags: { name },
    responseType: 'text',
  };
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

function runJourney() {
  const viajeId = crypto.randomUUID();
  const qr = request('POST /api/v1/viajes/{viajeId}/qr', `/api/v1/viajes/${viajeId}/qr`, 201,
    (body) => body?.viajeId === viajeId && typeof body.token === 'string' && body.token.trim().length > 0,
    { clienteId: clientId, validezSegundos: 30 });
  qrGenerationTotal.add(1);
  qrGenerationSuccess.add(qr !== null ? 1 : 0);
  if (!qr) return false;

  const validation = request('POST /api/v1/qr/validaciones', '/api/v1/qr/validaciones', 200,
    (body) => body?.valido === true && body.viajeId === viajeId,
    { token: qr.token, viajeId },
    { 'Idempotency-Key': crypto.randomUUID() });
  if (!validation) return false;

  const notification = request('POST /api/v1/notificaciones', '/api/v1/notificaciones', 202,
    (body) => hasTripReference(body, viajeId) && typeof body.notificacionId === 'string' && uuid.test(body.notificacionId),
    {
      destinatarioId: clientId,
      recipient: `k6+${viajeId}@example.invalid`,
      rol: 'CLIENTE',
      canal: 'EMAIL',
      asunto: 'QR validado',
      mensaje: 'Se validó el QR de tu viaje.',
      referencia: { tipo: 'VIAJE', id: viajeId },
    }, { Authorization: `Bearer ${operatorToken}`, 'Idempotency-Key': crypto.randomUUID() });
  notificationsTotal.add(1);
  if (!notification) {
    notificationsSuccess.add(0);
    notificationsRetried.add(0);
    return false;
  }

  const { notificacionId } = notification;
  const detail = request('GET /api/v1/notificaciones/{notificacionId}', `/api/v1/notificaciones/${notificacionId}`, 200,
    (body) => body?.notificacionId === notificacionId && hasTripReference(body, viajeId));

  const source = detail ?? notification;
  const delivered = detail !== null
    ? (detail.estado === 'ENVIADA' || detail.status === 'SENT')
    : (notification.estado === 'ENVIADA' || notification.status === 'SENT' || notification.success === true);
  const retried = (typeof source.retryCount === 'number' && source.retryCount > 0) ||
    (typeof source.intentos === 'number' && source.intentos > 1);
  notificationsSuccess.add(delivered ? 1 : 0);
  notificationsRetried.add(retried ? 1 : 0);
  return detail !== null;
}

export default function () {
  const completed = runJourney();
  journeyCompleted.add(completed);
  sleep(1);
}
