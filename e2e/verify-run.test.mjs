import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { verifyRun } from "./verify-run.mjs";

const names = [
  "two identical trip assignments are acknowledged and produce one tracked email",
  "trip QR is valid once and its exact replay is rejected",
];
// Generate genuine Node TAP, not hand-written success-looking log lines.
const temporary = mkdtempSync(join(tmpdir(), "e10-verifier-"));
let tap;
try {
  const files = names.map((name, index) => {
    const file = join(temporary, `${index}.test.mjs`);
    writeFileSync(file, `import test from 'node:test'; test(${JSON.stringify(name)}, () => {});`);
    return file;
  });
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT; // A nested fixture must run its own reporter.
  const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap", ...files], { encoding: "utf8", env });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^TAP version 13/);
  tap = result.stdout;
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
const completed = {
  Status: "exited", Running: false, ExitCode: 0,
  StartedAt: "2026-11-30T03:00:00.123456789Z", FinishedAt: "2026-11-30T03:00:01.123456789Z",
};

test("accepts one completed container and both genuine passing TAP cases", () => {
  assert.doesNotThrow(() => verifyRun(0, [completed], tap));
});
for (const [label, states] of [
  ["missing", []], ["multiple", [completed, completed]],
  ["Created despite Compose exit zero", [{ ...completed, Status: "created", StartedAt: "0001-01-01T00:00:00Z" }]],
  ["never started", [{ ...completed, StartedAt: "0001-01-01T00:00:00Z" }]],
  ["running", [{ ...completed, Status: "running", Running: true }]],
  ["failed", [{ ...completed, ExitCode: 1 }]],
  ["missing state", [null]], ["unfinished", [{ ...completed, FinishedAt: "0001-01-01T00:00:00Z" }]],
]) {
  test(`rejects ${label}`, () => assert.throws(() => verifyRun(0, states, tap)));
}
test("preserves a nonzero Compose failure even with passing container and TAP", () => {
  assert.throws(() => verifyRun(17, [completed], tap));
});
for (const [label, output] of [
  ["empty", ""], ["truncated", tap.slice(0, tap.indexOf("1..2"))],
  ["wrong case", tap.replaceAll(names[0], "unrelated case")],
  ["failed assertion", tap.replace("ok 1 -", "not ok 1 -")],
  ["skipped", tap.replace(`ok 1 - ${names[0]}`, `ok 1 - ${names[0]} # SKIP`)],
  ["fake summary", "TAP version 13\n# tests 2\n# pass 2\n# fail 0\n"],
  ["duplicate run", tap + tap], ["contradictory summary", tap.replace("# fail 0", "# fail 1")],
  ["unrelated console text", "backend says both tests passed\n" + tap],
  ["TODO", tap.replace(`ok 1 - ${names[0]}`, `ok 1 - ${names[0]} # TODO`)],
  ["missing case result", tap.replace(`ok 2 - ${names[1]}\n`, "")],
]) {
  test(`rejects ${label} TAP`, () => assert.throws(() => verifyRun(0, [completed], output)));
}

for (const [label, status, state, output, expected] of [
  ["completed proof", "0", JSON.stringify(completed), tap, 0],
  ["Created false success", "0", JSON.stringify({ ...completed, Status: "created" }), tap, 1],
  ["multiple containers", "0", `${JSON.stringify(completed)}\n${JSON.stringify(completed)}`, tap, 1],
  ["malformed state", "0", "{", tap, 1],
  ["empty state", "0", "", tap, 1],
  ["incomplete log", "0", JSON.stringify(completed), "TAP version 13\n", 1],
  ["nonzero Compose", "17", JSON.stringify(completed), tap, 17],
  ["invalid status", "NaN", JSON.stringify(completed), tap, 1],
  ["read error", "0", null, tap, 1],
]) {
  test(`CLI ${label}: exit ${expected}`, () => {
    const directory = mkdtempSync(join(tmpdir(), "e10-cli-"));
    try {
      const statePath = join(directory, "state.json");
      const tapPath = join(directory, "tap.log");
      if (state !== null) writeFileSync(statePath, state);
      writeFileSync(tapPath, output);
      const result = spawnSync(process.execPath, ["e2e/verify-run.mjs", status, statePath, tapPath], { encoding: "utf8" });
      assert.equal(result.status, expected, result.stderr);
      assert.match(result.stdout + result.stderr, expected === 0 ? /evidence accepted/ : /evidence rejected/);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
}

test("isolated Rabbit readiness checks application and AMQP listener, not runtime ping", () => {
  const compose = readFileSync(new URL("./docker-compose.yml", import.meta.url), "utf8");
  assert.ok(compose.includes("rabbitmq-diagnostics -q check_running && rabbitmq-diagnostics -q check_port_listener 5672"));
  assert.ok(compose.includes("rabbitmq: { condition: service_healthy }"));
  assert.ok(compose.includes('"--test-reporter=tap"'));
  assert.ok(!compose.includes('"rabbitmq-diagnostics", "-q", "ping"'));
});
