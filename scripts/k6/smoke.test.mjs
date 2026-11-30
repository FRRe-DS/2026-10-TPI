import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm';

const token = 'test-token';
const clientId = '00000000-0000-4000-8000-000000000001';

async function load(script, env = {}) {
  const calls = [];
  const checks = [];
  const sleeps = [];
  const metrics = {};
  const clock = { now: 0 };
  const scenario = { iterationInTest: 0, startTime: 0 };
  const vu = { idInTest: 1 };
  let nextUuid = 0;
  function request(method, url, body, params) {
    const call = { method, url, body, params };
    calls.push(call);
    return { status: http.status, timings: { duration: 42 }, ...http.respond?.(call) };
  }
  const http = {
    expectedStatuses: (status) => status,
    post: (url, body, params) => request('POST', url, JSON.parse(body), params),
    get: (url, params) => request('GET', url, undefined, params),
  };
  class Metric {
    constructor(name) { metrics[name] = []; this.samples = metrics[name]; }
    add(value) { this.samples.push(value); }
  }
  const context = createContext({
    __ENV: { ACCESS_TOKEN: token, CLIENT_ID: clientId, RECIPIENT_ID: 'test-client', ...env },
    crypto: { randomUUID: () => `00000000-0000-4000-8000-${String(++nextUuid).padStart(12, '0')}` },
    Date: { now: () => clock.now },
  });
  const mocks = {
    k6: {
      sleep: (seconds) => sleeps.push(seconds),
      check: (response, predicates) => {
        const results = Object.values(predicates).map((p) => Boolean(p(response)));
        checks.push(...results);
        return results.every(Boolean);
      },
    },
    'k6/http': { default: http },
    'k6/execution': { default: { scenario, vu } },
    'k6/data': { SharedArray: class { constructor(_name, factory) { return factory(); } } },
    'k6/metrics': { Counter: Metric, Rate: Metric, Trend: Metric },
  };
  async function source(filename) {
    return new SourceTextModule(await readFile(new URL(filename, import.meta.url), 'utf8'), { context });
  }
  const entry = await source(script);
  await entry.link(async (specifier) => {
    if (specifier === './performance.js') return source(specifier);
    const exports = mocks[specifier];
    return new SyntheticModule(Object.keys(exports), function () {
      for (const [name, value] of Object.entries(exports)) this.setExport(name, value);
    }, { context });
  });
  await entry.evaluate();
  return { run: entry.namespace.default, options: entry.namespace.options, calls, checks, sleeps, http, scenario, clock, metrics, vu };
}

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';

test('QR creates a different trip on every iteration and requires HTTP 201', async () => {
  const { run, calls, checks, options, http } = await load('qr.js');
  http.status = 201;
  run();
  http.status = 200;
  run();
  assert.deepEqual(checks, [true, false]);
  assert.notEqual(calls[0].url, calls[1].url);
  for (const { url, body, params } of calls) {
    assert.match(url, new RegExp(`^http://localhost:3000/api/v1/viajes/${uuid}/qr$`));
    assert.deepEqual(body, { clienteId: clientId, validezSegundos: 30 });
    assert.equal(params.headers.Authorization, `Bearer ${token}`);
    assert.equal(params.redirects, 0);
    assert.equal(params.tags.name, 'POST /api/v1/viajes/{viajeId}/qr');
  }
  assert.equal(options.thresholds.checks[0], 'rate==1');
  await assert.rejects(load('qr.js', { CLIENT_ID: '' }), /CLIENT_ID/);
});

test('notification uses a new idempotency key and the optional tenth recipient; requires HTTP 202', async () => {
  const { run, calls, checks, http, scenario } = await load('notifications.js', {
    RETRY_RECIPIENT_ID: 'retry-client', BASE_URL: 'http://backend:3000/',
  });
  for (const iteration of [8, 9, 10, 19]) {
    scenario.iterationInTest = iteration;
    http.status = iteration === 10 ? 201 : 202;
    run();
  }
  assert.deepEqual(checks, [true, true, false, true]);
  assert.deepEqual(calls.map(({ body }) => body.destinatarioId), ['test-client', 'retry-client', 'test-client', 'retry-client']);
  const keys = calls.map(({ params }) => params.headers['Idempotency-Key']);
  assert.equal(new Set(keys).size, calls.length);
  for (const { url, body, params } of calls) {
    assert.equal(url, 'http://backend:3000/api/v1/notificaciones');
    assert.equal(body.rol, 'CLIENTE');
    assert.equal(body.canal, 'EMAIL');
    assert.ok(body.asunto && body.mensaje);
    assert.equal(params.headers.Authorization, `Bearer ${token}`);
    assert.equal(params.redirects, 0);
  }
  for (const key of keys) assert.match(key, new RegExp(`^${uuid}$`));
  await assert.rejects(load('notifications.js', { ACCESS_TOKEN: '' }), /ACCESS_TOKEN/);
});

test('performance preserves the Group 7 stages and records only plateau starts', async () => {
  const { run, options, calls, clock, metrics, http } = await load('qr.js', { PERF_VUS: '100' });
  assert.deepEqual(JSON.parse(JSON.stringify(options.scenarios.performance)), {
    executor: 'ramping-vus', startVUs: 0,
    stages: [{ duration: '10s', target: 100 }, { duration: '45s', target: 100 }, { duration: '10s', target: 0 }],
    gracefulRampDown: '15s', gracefulStop: '15s',
  });
  assert.equal(options.thresholds, undefined);
  for (const [now, status] of [[9999, 201], [10000, 201], [54999, 302], [55000, 201]]) {
    clock.now = now;
    http.status = status;
    run();
  }
  assert.deepEqual(metrics, { plateau_requests: [1, 1], plateau_errors: [false, true], plateau_latency: [42, 42] });
  assert.equal(calls[0].params.timeout, '10s');
  assert.equal(calls[0].params.responseCallback, 201);
  await assert.rejects(load('qr.js', { PERF_VUS: '25' }), /PERF_VUS/);
  await assert.rejects(load('qr.js', { PERF_VUS: '50', PERF_STEADY_SECONDS: '0' }), /PERF_STEADY_SECONDS/);
});

const mixedEnv = {
  K6_QR_TOKEN: 'synthetic-client',
  K6_SERVICE_TOKEN: 'synthetic-service',
  K6_NOTIFICATION_TOKEN: 'synthetic-operator',
};
const notificacionId = '00000000-0000-4000-8000-123456789abc';
const qrToken = 'synthetic-returned-qr';
const steps = [
  ['POST', '/api/v1/viajes/{viajeId}/qr', 201, mixedEnv.K6_QR_TOKEN],
  ['POST', '/api/v1/qr/validaciones', 200, mixedEnv.K6_SERVICE_TOKEN],
  ['POST', '/api/v1/notificaciones', 202, mixedEnv.K6_NOTIFICATION_TOKEN],
  ['GET', '/api/v1/notificaciones/{notificacionId}', 200, mixedEnv.K6_NOTIFICATION_TOKEN],
];

function mixedResponses({ calls, http }, override = () => {}) {
  http.respond = () => {
    const index = (calls.length - 1) % steps.length;
    const viajeId = calls.at(-index - 1).url.split('/').at(-2);
    const reference = { tipo: 'VIAJE', id: viajeId };
    const bodies = [
      { viajeId, token: qrToken, qrId: 'not-the-token' },
      { viajeId, valido: true },
      { notificacionId, referencia: reference },
      { notificacionId, referencia: reference },
    ];
    const response = { status: steps[index][2], body: JSON.stringify(bodies[index]) };
    return { ...response, ...override(index, bodies[index]) };
  };
}

test('mixed completes four linked requests with the correct actor at each step', async () => {
  const harness = await load('mixed.js', { ...mixedEnv, BASE_URL: 'http://backend:3000/' });
  const { run, calls, checks, sleeps, options, metrics } = harness;
  mixedResponses(harness);
  run();
  run();
  assert.equal(calls.length, 8);
  assert.notEqual(calls[0].url, calls[4].url);
  assert.notEqual(calls[2].params.headers['Idempotency-Key'], calls[6].params.headers['Idempotency-Key']);
  for (const offset of [0, 4]) {
    const [create, validate, notify] = calls.slice(offset, offset + 4);
    const viajeId = create.url.split('/').at(-2);
    assert.match(viajeId, new RegExp(`^${uuid}$`));
    assert.deepEqual(create.body, { clienteId: clientId, validezSegundos: 30 });
    assert.deepEqual(validate.body, { token: qrToken, viajeId });
    const { asunto, mensaje, ...notification } = notify.body;
    assert.ok(asunto && mensaje);
    assert.deepEqual(notification, {
      destinatarioId: clientId, recipient: `k6+${viajeId}@example.invalid`,
      rol: 'CLIENTE', canal: 'EMAIL', referencia: { tipo: 'VIAJE', id: viajeId },
    });
    assert.match(notify.params.headers['Idempotency-Key'], new RegExp(`^${uuid}$`));
    for (const [index, [method, route, expected, actorToken]] of steps.entries()) {
      const call = calls[offset + index];
      assert.equal(call.method, method);
      assert.equal(call.url, `http://backend:3000${route.replace('{viajeId}', viajeId).replace('{notificacionId}', notificacionId)}`);
      assert.equal(call.params.headers.Authorization, `Bearer ${actorToken}`);
      assert.equal(call.params.redirects, 0);
      assert.equal(call.params.responseCallback, expected);
      assert.equal(call.params.responseType, 'text');
      assert.equal(call.params.tags.name, `${method} ${route}`);
    }
  }
  assert.deepEqual(sleeps, [1, 1]);
  assert.deepEqual(metrics.journey_completed, [true, true]);
  assert.ok(checks.length >= 8 && checks.every(Boolean));
  assert.equal(options.thresholds.checks[0], 'rate==1');
  assert.ok(!options.systemTags.includes('url'));
});

test('mixed assigns each VU a stable client identity from the supplied pool', async () => {
  const harness = await load('mixed.js', {
    ...mixedEnv, CLIENT_ID: '', K6_QR_TOKEN: '',
    K6_CLIENT_POOL: JSON.stringify([{ clientId: 'first', token: 'test-first' }, { clientId: 'second', token: 'test-second' }]),
  });
  mixedResponses(harness);
  for (const id of [1, 2, 3, 2]) {
    harness.vu.idInTest = id;
    harness.run();
  }
  const qr = harness.calls.filter(({ url }) => url.endsWith('/qr'));
  const notifications = harness.calls.filter(({ method, url }) => method === 'POST' && url.endsWith('/notificaciones'));
  assert.deepEqual(qr.map(({ body }) => body.clienteId), ['first', 'second', 'first', 'second']);
  assert.deepEqual(qr.map(({ params }) => params.headers.Authorization), ['Bearer test-first', 'Bearer test-second', 'Bearer test-first', 'Bearer test-second']);
  assert.deepEqual(notifications.map(({ body }) => body.destinatarioId), ['first', 'second', 'first', 'second']);
});

test('mixed rejects malformed pools without echoing credentials', async () => {
  for (const pool of ['[]', 'not-json-secret', '[{"clientId":"id","token":""}]']) {
    await assert.rejects(load('mixed.js', { ...mixedEnv, K6_CLIENT_POOL: pool }), {
      message: 'K6_CLIENT_POOL must be a nonempty JSON array of clientId/token pairs.',
    });
  }
});

test('mixed fails startup unless all four inputs are present', async () => {
  for (const name of [...Object.keys(mixedEnv), 'CLIENT_ID']) {
    await assert.rejects(load('mixed.js', { ...mixedEnv, [name]: '' }), new RegExp(name));
  }
});

test('mixed stops on a failed status or invalid response with no dependent calls', async (t) => {
  const badBodies = [
    [0, 'malformed JSON', () => ({ body: '{' })],
    [0, 'missing token', (body) => ({ ...body, token: '' })],
    [0, 'wrong trip', (body) => ({ ...body, viajeId: 'other-trip' })],
    [1, 'invalid QR', (body) => ({ ...body, valido: false })],
    [1, 'wrong validated trip', (body) => ({ ...body, viajeId: 'other-trip' })],
    [2, 'missing notification ID', (body) => ({ ...body, notificacionId: '' })],
    [2, 'wrong notification reference', (body) => ({ ...body, referencia: { ...body.referencia, id: 'other-trip' } })],
    [3, 'wrong fetched ID', (body) => ({ ...body, notificacionId: clientId })],
    [3, 'wrong fetched reference type', (body) => ({ ...body, referencia: { ...body.referencia, tipo: 'PAGO' } })],
  ];
  const failures = [
    ...steps.map((_, index) => [index, `wrong status at step ${index + 1}`, () => ({ status: 302 })]),
    ...badBodies.map(([index, label, change]) => [index, label, (body) =>
      label === 'malformed JSON' ? change() : { body: JSON.stringify(change(body)) }]),
  ];
  for (const [failedStep, label, override] of failures) {
    await t.test(label, async () => {
      const harness = await load('mixed.js', mixedEnv);
      const { run, calls, checks, metrics, sleeps } = harness;
      mixedResponses(harness, (index, body) => index === failedStep ? override(body) : undefined);
      run();
      assert.equal(calls.length, failedStep + 1);
      assert.ok(checks.includes(false));
      assert.deepEqual(metrics.journey_completed, [false]);
      assert.deepEqual(sleeps, [1]);
    });
  }
});

test('mixed records plateau metrics by request start without changing the performance profile', async () => {
  const harness = await load('mixed.js', { ...mixedEnv, PERF_VUS: '50' });
  const { run, options, calls, clock, metrics } = harness;
  clock.now = 9999;
  mixedResponses(harness, (index) => { clock.now = [10000, 54999, 55000, 55001][index]; });
  run();
  assert.equal(options.scenarios.performance.stages[0].target, 50);
  assert.equal(options.thresholds, undefined);
  assert.ok(calls.every(({ params }) => params.timeout === '10s'));
  assert.deepEqual(metrics, {
    plateau_requests: [1, 1], plateau_errors: [false, false], plateau_latency: [42, 42],
    journey_completed: [true],
  });
});
