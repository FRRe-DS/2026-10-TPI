import { context, metrics, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import type { RequestHandler } from 'express';
import { incomingTrace, reportTelemetry } from './telemetry';

const tracer = trace.getTracer('m8');
const meter = metrics.getMeter('m8');
const requests = meter.createCounter('m8.http.requests');
const duration = meter.createHistogram('m8.http.duration', {
  unit: 's',
  advice: { explicitBucketBoundaries: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10] },
});
const knownMethods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'CONNECT', 'OPTIONS', 'TRACE', 'PATCH']);

export const httpTelemetry: RequestHandler = (req, res, next) => {
  const method = knownMethods.has(req.method) ? req.method : '_OTHER';
  const start = process.hrtime.bigint();
  const parent = incomingTrace(req.headers.traceparent);
  tracer.startActiveSpan(method, { kind: SpanKind.SERVER }, parent, (span) => {
    const active = context.active();
    const complete = () => {
      res.off('finish', complete);
      res.off('close', complete);
      // Express route definitions are static templates. Never fall back to URL or baseUrl.
      const route = typeof req.route?.path === 'string' ? req.route.path : 'unmatched';
      const attributes = {
        'http.request.method': method,
        'http.route': route,
        'http.response.status_code': res.headersSent ? res.statusCode : 0,
      };
      requests.add(1, attributes, active);
      duration.record(Number(process.hrtime.bigint() - start) / 1e9, attributes, active);
      span.updateName(`${method} ${route}`).setAttributes(attributes);
      if (!res.writableFinished || res.statusCode >= 500) {
        span.setStatus({ code: SpanStatusCode.ERROR });
        context.with(active, () => reportTelemetry('ERROR', res.writableFinished ? 'http.server_error' : 'http.connection_closed'));
      }
      span.end();
    };
    res.once('finish', complete);
    res.once('close', complete);
    next();
  });
};
