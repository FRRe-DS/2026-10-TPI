import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const cases = [
  "two identical trip assignments are acknowledged and produce one tracked email",
  "trip QR is valid once and its exact replay is rejected",
];

function timestamp(value) {
  assert.equal(typeof value, "string", "missing container timestamp");
  const time = Date.parse(value);
  assert.ok(Number.isFinite(time) && time > 0, "container never started or finished");
  return time;
}

export function verifyRun(composeStatus, states, tap) {
  assert.equal(composeStatus, 0, "Compose failed; cannot accept test evidence");
  assert.ok(Array.isArray(states) && states.length === 1, "expected exactly one E2E container");
  const state = states[0];
  assert.ok(state && typeof state === "object", "missing container state");
  assert.equal(state.Status, "exited", "E2E container did not complete");
  assert.equal(state.Running, false, "E2E container is still running");
  assert.equal(state.ExitCode, 0, "E2E container failed");
  assert.ok(!state.OOMKilled && !state.Dead && !state.Error, "container runtime failure");
  assert.ok(timestamp(state.FinishedAt) >= timestamp(state.StartedAt), "invalid container lifecycle");

  verifyTap(tap);
}

function verifyTap(tap) {
  // Parse the deliberately pinned Node TAP reporter, from this container only.
  // Match the complete two-case grammar, not success substrings in Compose logs.
  assert.equal(typeof tap, "string", "missing TAP output");
  const lines = tap.trim().split(/\r?\n/);
  let cursor = 0;
  const expect = (line) => assert.equal(lines[cursor++], line, "incomplete or unexpected TAP evidence");
  expect("TAP version 13");
  for (const [index, name] of cases.entries()) {
    expect(`# Subtest: ${name}`);
    expect(`ok ${index + 1} - ${name}`);
    expect("  ---");
    assert.match(lines[cursor++] ?? "", /^  duration_ms: \d+(?:\.\d+)?$/, "missing case duration");
    if (lines[cursor] === "  type: 'test'") cursor += 1; // Node 22+ metadata.
    expect("  ...");
  }
  for (const line of ["1..2", "# tests 2", "# suites 0", "# pass 2", "# fail 0",
    "# cancelled 0", "# skipped 0", "# todo 0"]) expect(line);
  assert.match(lines[cursor++] ?? "", /^# duration_ms \d+(?:\.\d+)?$/, "missing completed TAP summary");
  assert.equal(cursor, lines.length, "unexpected extra TAP output");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [status, statePath, tapPath] = process.argv.slice(2);
  try {
    assert.equal(process.argv.length, 5, "usage: node e2e/verify-run.mjs COMPOSE_STATUS STATE_JSON TAP_LOG");
    assert.match(status, /^(0|[1-9]\d{0,2})$/, "invalid Compose status");
    assert.ok(Number(status) <= 255, "invalid Compose status");
    const states = readFileSync(statePath, "utf8").trim().split(/\r?\n/).map((line) => JSON.parse(line));
    verifyRun(Number(status), states, readFileSync(tapPath, "utf8"));
    console.log("E2E evidence accepted: notification PASS; QR PASS; one completed container");
  } catch (error) {
    console.error(`E2E evidence rejected: ${error.message}`);
    process.exitCode = /^[1-9]\d{0,2}$/.test(status) && Number(status) <= 255 ? Number(status) : 1;
  }
}
