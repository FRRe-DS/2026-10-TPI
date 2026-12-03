import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm';

const token = 'test-token';
const clientId = '00000000-0000-4000-8000-000000000001';
const notificacionId = '00000000-0000-4000-8000-123456789abc';
const qrToken = 'synthetic-returned-qr';
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';

const steps = [
  ['POST', '/api/v1/viajes/{viajeId}/qr', 201],
  ['POST', '/api/v1/qr/validaciones', 200],
  ['POST', '/api/v1/notificaciones', 202],
  ['GET', '/api/v1/notificaciones/{notificacionId}', 200],
];

async function load(env = {}) {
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
    constructor(name) {
      metrics[name] = [];
      this.samples = metrics[name];
    }
    add(value) {
      this.samples.push(value);
    }
  }

  const context = createContext({
    __ENV: { ACCESS_TOKEN: token, OPERATOR_TOKEN: 'operator-token', CLIENT_ID: clientId, ...env },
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
    'k6/metrics': { Counter: Metric, Rate: Metric, Trend: Metric },
  };

  const entry = new SourceTextModule(
    await readFile(new URL('mixed.js', import.meta.url), 'utf8'),
    { context },
  );
  await entry.link(async (specifier) => {
    const exports = mocks[specifier];
    return new SyntheticModule(Object.keys(exports), function () {
      for (const [name, value] of Object.entries(exports)) this.setExport(name, value);
    }, { context });
  });
  await entry.evaluate();
  return {
    run: entry.namespace.default,
    options: entry.namespace.options,
    calls,
    checks,
    sleeps,
    http,
    scenario,
    clock,
    metrics,
  };
}

function mixedResponses({ calls, http }, override = () => {}) {
  http.respond = () => {
    const index = (calls.length - 1) % steps.length;
    const viajeId = calls.at(-index - 1).url.split('/').at(-2);
    const reference = { tipo: 'VIAJE', id: viajeId };
    const bodies = [
      { viajeId, token: qrToken, qrId: 'not-the-token' },
      { viajeId, valido: true },
      { notificacionId, referencia: reference, estado: 'ENVIADA', retryCount: 0, intentos: 1 },
      { notificacionId, referencia: reference, estado: 'ENVIADA', retryCount: 0, intentos: 1 },
    ];
    const response = { status: steps[index][2], body: JSON.stringify(bodies[index]) };
    return { ...response, ...override(index, bodies[index]) };
  };
}

test('completes four linked requests with a single token and records module metrics', async () => {
  const harness = await load({ BASE_URL: 'http://localhost:3000/' });
  const { run, calls, checks, sleeps, options, metrics } = harness;
  mixedResponses(harness);
  run();
  run();
  assert.equal(calls.length, 8);
  assert.notEqual(calls[0].url, calls[4].url);
  assert.notEqual(calls[1].params.headers['Idempotency-Key'], calls[5].params.headers['Idempotency-Key']);
  assert.notEqual(calls[2].params.headers['Idempotency-Key'], calls[6].params.headers['Idempotency-Key']);
  for (const offset of [0, 4]) {
    const [create, validate, notify] = calls.slice(offset, offset + 4);
    const viajeId = create.url.split('/').at(-2);
    assert.match(viajeId, new RegExp(`^${uuid}$`));
    assert.deepEqual(create.body, { clienteId: clientId, validezSegundos: 30 });
    assert.deepEqual(validate.body, { token: qrToken, viajeId });
    assert.match(validate.params.headers['Idempotency-Key'], new RegExp(`^${uuid}$`));
    const { asunto, mensaje, ...notification } = notify.body;
    assert.ok(asunto && mensaje);
    assert.deepEqual(notification, {
      destinatarioId: clientId,
      recipient: `k6+${viajeId}@example.invalid`,
      rol: 'CLIENTE',
      canal: 'EMAIL',
      referencia: { tipo: 'VIAJE', id: viajeId },
    });
    assert.match(notify.params.headers['Idempotency-Key'], new RegExp(`^${uuid}$`));
    for (const [index, [method, route, expected]] of steps.entries()) {
      const call = calls[offset + index];
      assert.equal(call.method, method);
      assert.equal(
        call.url,
        `http://localhost:3000${route.replace('{viajeId}', viajeId).replace('{notificacionId}', notificacionId)}`,
      );
      assert.equal(call.params.headers.Authorization, `Bearer ${index === 2 ? 'operator-token' : token}`);
      assert.equal(call.params.redirects, 0);
      assert.equal(call.params.responseCallback, expected);
      assert.equal(call.params.responseType, 'text');
      assert.equal(call.params.tags.name, `${method} ${route}`);
    }
  }
  assert.deepEqual(sleeps, [1, 1]);
  assert.deepEqual(metrics.journey_completed, [true, true]);
  assert.deepEqual(metrics.qr_generation_total, [1, 1]);
  assert.deepEqual(metrics.qr_generation_success, [1, 1]);
  assert.deepEqual(metrics.notifications_total, [1, 1]);
  assert.deepEqual(metrics.notifications_success, [1, 1]);
  assert.deepEqual(metrics.notifications_retried, [0, 0]);
  assert.ok(checks.length >= 8 && checks.every(Boolean));
  assert.equal(options.thresholds.checks[0], 'rate==1');
  assert.ok(!options.systemTags.includes('url'));
});

test('fails startup without ACCESS_TOKEN and defaults CLIENT_ID to k6-client', async () => {
  await assert.rejects(load({ ACCESS_TOKEN: '' }), /ACCESS_TOKEN/);
  await assert.rejects(load({ OPERATOR_TOKEN: '' }), /OPERATOR_TOKEN/);
  const harness = await load({ CLIENT_ID: '' });
  mixedResponses(harness);
  harness.run();
  assert.equal(harness.calls[0].body.clienteId, 'k6-client');
  assert.equal(harness.calls[2].body.destinatarioId, 'k6-client');
});

test('stops on a failed status or invalid response with no dependent calls', async (t) => {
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
    ...badBodies.map(([index, label, change]) => [
      index,
      label,
      (body) => (label === 'malformed JSON' ? change() : { body: JSON.stringify(change(body)) }),
    ]),
  ];
  for (const [failedStep, label, override] of failures) {
    await t.test(label, async () => {
      const harness = await load();
      const { run, calls, checks, metrics, sleeps } = harness;
      mixedResponses(harness, (index, body) => (index === failedStep ? override(body) : undefined));
      run();
      assert.equal(calls.length, failedStep + 1);
      assert.ok(checks.includes(false));
      assert.deepEqual(metrics.journey_completed, [false]);
      assert.deepEqual(sleeps, [1]);
      assert.deepEqual(metrics.qr_generation_total, [1]);
      assert.deepEqual(metrics.qr_generation_success, [failedStep === 0 ? 0 : 1]);
      if (failedStep >= 2) {
        assert.deepEqual(metrics.notifications_total, [1]);
        assert.deepEqual(metrics.notifications_success, [failedStep === 2 ? 0 : 1]);
        assert.deepEqual(metrics.notifications_retried, [0]);
      } else {
        assert.deepEqual(metrics.notifications_total, []);
      }
    });
  }
});

test('tracks notification delivery status and retries accurately', async () => {
  const harness = await load();
  mixedResponses(harness, (index, body) => {
    if (index === 3) {
      return { body: JSON.stringify({ ...body, estado: 'FALLIDA', retryCount: 2, intentos: 3 }) };
    }
    return undefined;
  });
  harness.run();
  assert.deepEqual(harness.metrics.notifications_total, [1]);
  assert.deepEqual(harness.metrics.notifications_success, [0]);
  assert.deepEqual(harness.metrics.notifications_retried, [1]);
  assert.deepEqual(harness.metrics.journey_completed, [true]);

  const retriedSuccess = await load();
  mixedResponses(retriedSuccess, (index, body) => {
    if (index === 3) {
      return { body: JSON.stringify({ ...body, status: 'SENT', retryCount: 0, intentos: 2 }) };
    }
    return undefined;
  });
  retriedSuccess.run();
  assert.deepEqual(retriedSuccess.metrics.notifications_success, [1]);
  assert.deepEqual(retriedSuccess.metrics.notifications_retried, [1]);
});

test('records plateau metrics for ramping-vus profile and validates PERF_* variables', async () => {
  const harness = await load({ PERF_VUS: '100' });
  const { run, options, calls, clock, metrics } = harness;
  assert.deepEqual(JSON.parse(JSON.stringify(options.scenarios.performance)), {
    executor: 'ramping-vus',
    startVUs: 0,
    stages: [
      { duration: '10s', target: 100 },
      { duration: '45s', target: 100 },
      { duration: '10s', target: 0 },
    ],
    gracefulRampDown: '15s',
    gracefulStop: '15s',
  });
  assert.equal(options.thresholds, undefined);
  clock.now = 9999;
  mixedResponses(harness, (index) => {
    clock.now = [10000, 54999, 55000, 55001][index];
  });
  run();
  assert.equal(metrics.plateau_requests.length, 2);
  assert.deepEqual(metrics.plateau_errors, [false, false]);
  assert.deepEqual(metrics.plateau_latency, [42, 42]);
  assert.ok(calls.every(({ params }) => params.timeout === '10s'));

  await assert.rejects(load({ PERF_VUS: '25' }), /PERF_VUS/);
  await assert.rejects(load({ PERF_VUS: '50', PERF_STEADY_SECONDS: '0' }), /PERF_STEADY_SECONDS/);
});
