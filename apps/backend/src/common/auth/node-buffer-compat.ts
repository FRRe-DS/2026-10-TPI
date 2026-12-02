import * as bufferModule from 'node:buffer';

const mutableBuffer = bufferModule as unknown as { SlowBuffer?: typeof Buffer };
if (!mutableBuffer.SlowBuffer) {
  mutableBuffer.SlowBuffer = Buffer;
}
