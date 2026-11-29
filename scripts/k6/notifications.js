import { check, sleep } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';
import { baseUrl, inPlateau, recordPlateau, requestOptions } from './performance.js';

export { options } from './performance.js';

const { ACCESS_TOKEN, RECIPIENT_ID, RETRY_RECIPIENT_ID } = __ENV;
const expectedStatus = 202;
const params = requestOptions(expectedStatus);

if (!ACCESS_TOKEN || !RECIPIENT_ID) {
  throw new Error('Set ACCESS_TOKEN and RECIPIENT_ID before running the notification test.');
}

export default function () {
  const useRetryRecipient = RETRY_RECIPIENT_ID && (exec.scenario.iterationInTest + 1) % 10 === 0;
  const body = JSON.stringify({
    destinatarioId: useRetryRecipient ? RETRY_RECIPIENT_ID : RECIPIENT_ID,
    rol: 'CLIENTE',
    canal: 'EMAIL',
    asunto: 'k6 notification test',
    mensaje: 'Test message for the local mail sink.',
  });
  const requestParams = {
    ...params,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${ACCESS_TOKEN}`,
      'Idempotency-Key': crypto.randomUUID(),
    },
  };
  const startedInPlateau = inPlateau();
  const response = http.post(`${baseUrl}/api/v1/notificaciones`, body, requestParams);
  recordPlateau(response, expectedStatus, startedInPlateau);
  check(response, { 'Notification intake accepted (202)': (r) => r.status === expectedStatus });
  sleep(1);
}
