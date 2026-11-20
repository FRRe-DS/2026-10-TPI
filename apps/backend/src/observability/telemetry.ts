import { context, metrics, ROOT_CONTEXT, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { logs, SeverityNumber } from '@opentelemetry/api-logs';
import { W3CTraceContextPropagator } from '@opentelemetry/core';

const scope = 'm8';
const tracer = trace.getTracer(scope);
const meter = metrics.getMeter(scope);
const logger = logs.getLogger(scope);
const propagator = new W3CTraceContextPropagator();

// These counters accept bounded outcomes, never identifiers or business payloads.
const notifications = meter.createCounter('m8.notification.completed');
const qr = meter.createCounter('m8.qr.completed');
const messages = meter.createCounter('m8.rabbit.messages');

export function recordNotification(outcome: 'accepted' | 'failed', retried: boolean): void {
  notifications.add(1, { outcome, retried });
}

export function recordQr(outcome: 'generated' | 'failed'): void {
  qr.add(1, { outcome });
}

export function recordRabbit(outcome: 'processed' | 'retry' | 'failed' | 'malformed' | 'requeued'): void {
  messages.add(1, { outcome });
}

export function reportTelemetry(severity: 'INFO' | 'WARN' | 'ERROR', event: string): void {
  // Callers supply static event codes, not exception messages or stacks.
  const span = trace.getActiveSpan();
  if (severity === 'ERROR') span?.setStatus({ code: SpanStatusCode.ERROR });
  span?.addEvent(event);
  logger.emit({ severityNumber: SeverityNumber[severity], severityText: severity, body: event, context: context.active() });
}

export function incomingTrace(traceparent: unknown) {
  if (typeof traceparent !== 'string' || traceparent.length > 128) return ROOT_CONTEXT;
  // Deliberately exclude baggage and tracestate from untrusted carriers.
  return propagator.extract(ROOT_CONTEXT, { traceparent }, {
    get: (carrier, key) => key === 'traceparent' ? carrier.traceparent : undefined,
    keys: () => ['traceparent'],
  });
}

export function getTraceHeaders(): { traceparent?: string } {
  const headers: { traceparent?: string } = {};
  propagator.inject(context.active(), headers, {
    set: (carrier, key, value) => { if (key === 'traceparent') carrier.traceparent = value; },
  });
  return headers;
}

export async function traceOperation<T>(
  name: string,
  operation: () => Promise<T>,
  options?: { traceparent?: unknown; consumer?: boolean },
): Promise<T> {
  const parent = options?.consumer ? incomingTrace(options.traceparent) : context.active();
  return tracer.startActiveSpan(name, { kind: options?.consumer ? SpanKind.CONSUMER : SpanKind.INTERNAL }, parent, async (span) => {
    try {
      return await operation();
    } catch (error) {
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw error;
    } finally {
      span.end();
    }
  });
}
