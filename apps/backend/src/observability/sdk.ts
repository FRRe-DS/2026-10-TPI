import { NodeSDK } from '@opentelemetry/sdk-node';
import { W3CTraceContextPropagator } from '@opentelemetry/core';

let sdk: NodeSDK | undefined;

export function startTelemetry(): void {
  if (sdk || process.env.OTEL_SDK_DISABLED !== 'false') return;

  process.env.OTEL_SERVICE_NAME ||= 'm8-backend';
  process.env.OTEL_EXPORTER_OTLP_PROTOCOL ||= 'http/protobuf';
  // Skip host/process metadata (which can include command-line arguments).
  try {
    const instance = new NodeSDK({
      autoDetectResources: false,
      serviceName: process.env.OTEL_SERVICE_NAME,
      textMapPropagator: new W3CTraceContextPropagator(),
    });
    instance.start();
    sdk = instance;
  } catch {
    // Don't log exception text: exporter configuration can include credentials.
    console.warn('[Observability] OpenTelemetry no se pudo iniciar');
  }
}

export async function stopTelemetry(): Promise<void> {
  const instance = sdk;
  sdk = undefined;
  try {
    await instance?.shutdown();
  } catch {
    console.warn('[Observability] No se pudo completar la exportación de telemetría');
  }
}
