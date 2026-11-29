import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { promisify } from 'node:util';

const traceId = '0123456789abcdef0123456789abcdef';

it.each([
  ['predeterminado', undefined, 'm8-backend'],
  ['configurado', 'm8-custom', 'm8-custom'],
])('exporta señales OTLP correlacionadas con el nombre de servicio %s y sin datos sensibles', async (_, configuredName, expectedName) => {
  const received = new Map<string, string>();
  const collector = createServer((req, res) => {
    req.setEncoding('utf8');
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      received.set(req.url!, body);
      res.setHeader('content-type', 'application/json');
      res.end('{}');
    });
  });
  await new Promise<void>((ready) => collector.listen(0, '127.0.0.1', ready));
  try {
    // Run under Node, not Jest's VM: the OTLP transport uses dynamic imports.
    await promisify(execFile)(process.execPath, ['-r', 'ts-node/register/transpile-only', '-e', `
      const { startTelemetry, stopTelemetry } = require('./src/observability/sdk');
      startTelemetry();
      const app = require('express')();
      const request = require('supertest');
      const { httpTelemetry } = require('./src/observability/http-telemetry');
      const { recordQr, reportTelemetry, traceOperation } = require('./src/observability/telemetry');
      app.use(httpTelemetry);
      app.get('/qr/:token', async (_, res) => {
        await traceOperation('m8.qr.generate', async () => {
          recordQr('failed');
          reportTelemetry('ERROR', 'qr.rendering.failed');
          throw new Error('secret-exception');
        }).catch(() => res.status(500).end());
      });
      async function exercise() {
        await request(app).get('/qr/secret-path?key=secret-query')
          .set('traceparent', '00-${traceId}-0123456789abcdef-01')
          .set('authorization', 'Bearer secret-header')
          .set('baggage', 'user=secret-baggage')
          .expect(500);
        await stopTelemetry();
      }
      exercise().catch((err) => { console.error(err); process.exitCode = 1; });
    `], {
      cwd: resolve(__dirname, '../..'),
      timeout: 6000,
      env: {
        PATH: process.env.PATH,
        OTEL_SDK_DISABLED: 'false',
        OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${(collector.address() as AddressInfo).port}`,
        OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
        OTEL_EXPORTER_OTLP_TIMEOUT: '1000',
        ...(configuredName === undefined ? {} : { OTEL_SERVICE_NAME: configuredName }),
      },
    });

    expect(received.get('/v1/metrics')).toEqual(expect.stringContaining('m8.http.requests'));
    expect(received.get('/v1/metrics')).toEqual(expect.stringContaining('m8.http.duration'));
    expect(received.get('/v1/metrics')).toEqual(expect.stringContaining('m8.qr.completed'));
    expect(received.get('/v1/traces')).toEqual(expect.stringContaining('GET /qr/:token'));
    expect(received.get('/v1/traces')).toEqual(expect.stringContaining('m8.qr.generate'));
    expect(received.get('/v1/logs')).toEqual(expect.stringContaining('qr.rendering.failed'));
    expect(received.get('/v1/logs')).toEqual(expect.stringContaining(traceId));
    expect(received.get('/v1/traces')).toEqual(expect.stringContaining(traceId));
    expect([...received.values()].join('\n')).not.toContain('secret-');
    for (const [path, resourceKey] of [
      ['/v1/metrics', 'resourceMetrics'],
      ['/v1/traces', 'resourceSpans'],
      ['/v1/logs', 'resourceLogs'],
    ]) {
      const [{ resource }] = JSON.parse(received.get(path)!)[resourceKey];
      expect(resource.attributes).toContainEqual({
        key: 'service.name',
        value: { stringValue: expectedName },
      });
      expect(resource.attributes).not.toEqual(expect.arrayContaining([
        expect.objectContaining({ key: expect.stringMatching(/^(host|process)\./) }),
      ]));
    }
  } finally {
    await new Promise<void>((done, reject) => collector.close((err) => err ? reject(err) : done()));
  }
}, 10000);
