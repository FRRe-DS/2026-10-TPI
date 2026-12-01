import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const backend = "http://backend:3000/api/v1";
const rabbit = "http://rabbitmq:15672/api";
const mailpit = "http://mailpit:8025/api/v1";
const mainQueue = "m8_notifications_queue";
const retryQueue = `${mainQueue}.retry.trip.assigned`;
const failedQueue = "notifications.failed";

async function json(url, { headers, body } = {}) {
  const response = await fetch(url, {
    headers: body === undefined ? headers : { ...headers, "content-type": "application/json" },
    method: body === undefined ? "GET" : "POST",
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(response.status, 200, `${new URL(url).pathname}: unexpected HTTP status`);
  return response.json();
}

async function eventually(label, probe) {
  const deadline = performance.now() + 45_000;
  let lastError;
  do {
    try {
      return await probe();
    } catch (error) {
      lastError = error;
    }
    await delay(400);
  } while (performance.now() < deadline);
  throw new Error(`${label}: ${lastError?.message}`, { cause: lastError });
}

test("two identical trip assignments are acknowledged and produce one tracked email", async () => {
  const credentials = Buffer.from(
    `${process.env.E2E_RABBIT_USER}:${process.env.E2E_RABBIT_PASSWORD}`,
  ).toString("base64");
  const rabbitRequest = (path, body) => json(`${rabbit}${path}`, {
    headers: { authorization: `Basic ${credentials}` }, body,
  });
  const queue = (name) => rabbitRequest(`/queues/%2F/${encodeURIComponent(name)}`);
  const initialAckCount = await eventually("M8 consumer ready on the empty queue", async () => {
    const info = await queue(mainQueue);
    assert.ok(info.consumers > 0, "M8 has not registered a consumer");
    assert.equal(info.messages, 0);
    assert.equal((await queue(retryQueue)).messages, 0);
    assert.equal((await queue(failedQueue)).messages, 0);
    return info.message_stats?.ack ?? 0;
  });

  const tripId = randomUUID();
  const eventId = randomUUID();
  const passengerId = randomUUID();
  const recipient = `m8-e2e-${tripId}@example.test`;
  const payload = JSON.stringify({
    eventId, eventType: "trip.assigned", timestamp: new Date().toISOString(), version: "1.0",
    data: {
      tripId, passengerId, passengerEmail: recipient,
      driverId: randomUUID(), driverName: "E2E Driver", vehicleModel: "E2E Vehicle",
      vehiclePlate: "E2E-001", estimatedArrivalMinutes: 5,
    },
  });

  for (let n = 1; n <= 2; n += 1) {
    const published = await rabbitRequest("/exchanges/%2F/urban_mobility_events/publish", {
      properties: { delivery_mode: 2, content_type: "application/json" },
      routing_key: "trip.assigned", payload, payload_encoding: "string",
    });
    assert.equal(published.routed, true, `RabbitMQ did not route delivery ${n}`);
  }

  await eventually("both deliveries acknowledged and queue drained", async () => {
    const info = await queue(mainQueue);
    assert.equal(info.message_stats?.ack ?? 0, initialAckCount + 2, "expected two more ACKs");
    assert.equal(info.messages_ready, 0);
    assert.equal(info.messages_unacknowledged, 0);
  });
  assert.equal((await queue(retryQueue)).messages, 0, "unexpected delivery retry");
  assert.equal((await queue(failedQueue)).messages, 0, "unexpected failed delivery");

  const { access_token: serviceToken } = await json(`${backend}/auth/dev/token`, {
    body: { role: "SERVICIO", sub: "e2e-assignment-runner" },
  });
  const authHeaders = { authorization: `Bearer ${serviceToken}` };

  const trackingUrl = `${backend}/notificaciones?referenciaId=${tripId}`;
  const notification = await eventually("one sent notification tracked by M8", async () => {
    const page = await json(trackingUrl, { headers: authHeaders });
    assert.equal(page.totalElementos, 1, "notification count for this trip");
    const [item] = page.items;
    assert.equal(item.estado, "ENVIADA");
    assert.equal(item.intentos, 1);
    assert.ok(item.enviadoEn);
    return item;
  });
  assert.ok(notification.notificacionId);
  assert.equal(notification.eventoId, eventId);
  assert.equal(notification.referencia?.id, tripId);
  assert.equal(notification.destinatarioId, passengerId);
  assert.equal(notification.recipient, recipient);
  assert.equal(notification.canal, "EMAIL");
  assert.equal(notification.asunto, `Conductor asignado al viaje: ${tripId}`);
  const attempts = await json(`${backend}/notificaciones/${notification.notificacionId}/intentos`, {
    headers: authHeaders,
  });
  assert.equal(attempts.totalElementos, 1);
  assert.equal(attempts.items[0].numero, 1);
  assert.equal(attempts.items[0].canal, "EMAIL");
  assert.equal(attempts.items[0].resultado, "EXITO");

  const readMail = async () => {
    const { messages } = await json(`${mailpit}/messages`);
    return messages.filter(({ To }) => To?.some(({ Address }) => Address === recipient));
  };
  const mail = await eventually("Mailpit receives the assignment email", async () => {
    const messages = await readMail();
    assert.ok(messages.length > 0, "no email for test recipient");
    return messages;
  });
  assert.equal(mail.length, 1, "duplicate SMTP email for this recipient");
  assert.equal(mail[0].Subject, notification.asunto);
  await delay(3_000);
  assert.equal((await readMail()).length, 1, "delayed duplicate SMTP email");
  assert.equal(
    (await json(trackingUrl, { headers: authHeaders })).totalElementos,
    1,
    "delayed duplicate tracked notification",
  );
});
