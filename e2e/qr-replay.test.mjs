import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

async function post(path, body, expectedStatus) {
  const response = await fetch(`http://backend:3000/api/v1${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(response.status, expectedStatus, `${path}: unexpected HTTP status`);
  return response.json();
}

test("trip QR is valid once and its exact replay is rejected", async () => {
  const viajeId = randomUUID();
  const issued = await post(`/viajes/${viajeId}/qr`, {
    clienteId: randomUUID(), validezSegundos: 600,
  }, 201);
  assert.equal(issued.viajeId, viajeId);
  assert.ok(typeof issued.token === "string" && issued.token.length > 0);

  // No Idempotency-Key: these are distinct validation operations, not cached retries.
  const body = { token: issued.token, viajeId };
  const accepted = await post("/qr/validaciones", body, 200);
  assert.equal(accepted.viajeId, viajeId);
  assert.equal(accepted.valido, true);
  const replay = await post("/qr/validaciones", body, 409);
  assert.equal(replay.type, "/errores/qr-usado");
});
