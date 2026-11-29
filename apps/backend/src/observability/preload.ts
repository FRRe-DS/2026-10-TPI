import * as dotenv from 'dotenv';
import { resolve } from 'node:path';
import { startTelemetry } from './sdk';

// Load configuration and start the SDK before importing Nest or application modules.
dotenv.config({ path: resolve(__dirname, '../../../../.env') });
dotenv.config();
startTelemetry();
