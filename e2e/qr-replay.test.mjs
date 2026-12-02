import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

async function post(path, body, expectedStatus, extraHeaders = {}) {
  const response = await fetch(`http://backend:3000/api/v1${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...extraHeaders },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(response.status, expectedStatus, `${path}: unexpected HTTP status`);
  return response.json();
}

test("trip QR is valid once and its exact replay is rejected", async () => {
  const { access_token: serviceToken } = await post("/auth/dev/token", {
    role: "SERVICIO",
    sub: "e2e-qr-runner",
  }, 200);
  assert.ok(typeof serviceToken === "string" && serviceToken.length > 0);
  const auth = { authorization: `Bearer ${serviceToken}` };

  const viajeId = randomUUID();
  const clienteId = randomUUID();
  const replaced = await post(`/viajes/${viajeId}/qr`, {
    clienteId, validezSegundos: 600,
  }, 201, auth);
  const issued = await post(`/viajes/${viajeId}/qr`, {
    clienteId, validezSegundos: 600,
  }, 201, auth);
  assert.equal(issued.viajeId, viajeId);
  assert.ok(typeof issued.token === "string" && issued.token.length > 0);

  // Distinct Idempotency-Key per validation operation (not cached retries).
  const superseded = await post("/qr/validaciones", { token: replaced.token, viajeId }, 409, {
    ...auth,
    "idempotency-key": randomUUID(),
  });
  assert.equal(superseded.type, "/errores/qr-reemplazado");

  const body = { token: issued.token, viajeId };
  const accepted = await post("/qr/validaciones", body, 200, {
    ...auth,
    "idempotency-key": randomUUID(),
  });
  assert.equal(accepted.viajeId, viajeId);
  assert.equal(accepted.valido, true);
  const replay = await post("/qr/validaciones", body, 409, {
    ...auth,
    "idempotency-key": randomUUID(),
  });
  assert.equal(replay.type, "/errores/qr-usado");
});
