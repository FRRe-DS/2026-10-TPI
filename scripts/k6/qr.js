import { check, sleep } from 'k6';
import http from 'k6/http';
import { baseUrl, inPlateau, recordPlateau, requestOptions } from './performance.js';

export { options } from './performance.js';

const { ACCESS_TOKEN, CLIENT_ID } = __ENV;
const expectedStatus = 201;
const params = {
  ...requestOptions(expectedStatus),
  headers: {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${ACCESS_TOKEN}`,
  },
  tags: { name: 'POST /api/v1/viajes/{viajeId}/qr' },
};

if (!ACCESS_TOKEN || !CLIENT_ID) {
  throw new Error('Set ACCESS_TOKEN and CLIENT_ID before running the QR test.');
}

const body = JSON.stringify({ clienteId: CLIENT_ID, validezSegundos: 30 });

export default function () {
  const tripId = crypto.randomUUID();
  const startedInPlateau = inPlateau();
  const response = http.post(`${baseUrl}/api/v1/viajes/${tripId}/qr`, body, params);
  recordPlateau(response, expectedStatus, startedInPlateau);
  check(response, { 'QR created (201)': (r) => r.status === expectedStatus });
  sleep(1);
}
