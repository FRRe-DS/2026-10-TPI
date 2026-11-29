import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { stopTelemetry } from './sdk';

@Injectable()
export class TelemetryLifecycle implements OnApplicationShutdown {
  onApplicationShutdown(): Promise<void> {
    return stopTelemetry();
  }
}
