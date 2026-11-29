import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm';

const token = 'test-token';
const clientId = '00000000-0000-4000-8000-000000000001';

async function load(script, env = {}) {
  const calls = [];
  const checks = [];
  const metrics = {};
  const clock = { now: 0 };
  const scenario = { iterationInTest: 0, startTime: 0 };
  const http = {
    expectedStatuses: (status) => status,
    post: (url, body, params) => {
      calls.push({ url, body: JSON.parse(body), params });
      return { status: http.status, timings: { duration: 42 } };
    },
  };
  class Metric {
    constructor(name) { metrics[name] = []; this.samples = metrics[name]; }
    add(value) { this.samples.push(value); }
  }
  const context = createContext({
    __ENV: { ACCESS_TOKEN: token, CLIENT_ID: clientId, RECIPIENT_ID: 'test-client', ...env },
    crypto: { randomUUID },
    Date: { now: () => clock.now },
  });
  const mocks = {
    k6: {
      sleep: () => {},
      check: (response, predicates) => checks.push(...Object.values(predicates).map((p) => p(response))),
    },
    'k6/http': { default: http },
    'k6/execution': { default: { scenario } },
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
  return { run: entry.namespace.default, options: entry.namespace.options, calls, checks, http, scenario, clock, metrics };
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
