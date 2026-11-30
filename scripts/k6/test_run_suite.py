import contextlib
from datetime import datetime, timezone
import io
import json
import os
from pathlib import Path
from subprocess import CompletedProcess
import tempfile
import unittest
from unittest.mock import patch

import run
import run_suite
from test_run import METRICS, PROM


APP = {
    "BASE_URL": "http://127.0.0.1:3000",
    "CLIENT_ID": "synthetic-client",
    "K6_QR_TOKEN": "test-qr-secret",
    "K6_SERVICE_TOKEN": "test-service-secret",
    "K6_NOTIFICATION_TOKEN": "test-notification-secret",
}
PROFILE = {"ramp_up": 10, "steady": 45, "ramp_down": 10}
LEVELS = [50, 100, 500, 1000]
START = 1700000000


class SuiteTests(unittest.TestCase):
    def invoke(self, ambient=None, fail_index=None, omit_journey=False, sparse=False):
        def subprocess_run(command, *, env, timeout):
            index = len(calls)
            calls.append((command, env, timeout))
            snapshots.append(json.loads(next(Path.cwd().glob("k6-mixed-*/report.json")).read_text()))
            if index == fail_index:
                raise FileNotFoundError("k6 unavailable")
            errors = (25, 50, 100, 75)[index]
            metrics = {**METRICS,
                       "plateau_errors": {"passes": errors, "fails": 100 - errors},
                       "plateau_latency": {**METRICS["plateau_latency"], "p(95)": 20 * (index + 1)}}
            if not omit_journey:
                metrics["journey_completed"] = {"value": 1 - errors / 100, "passes": 100 - errors, "fails": errors}
            Path(command[command.index("--summary-export") + 1]).write_text(json.dumps({"metrics": metrics}))
            return CompletedProcess(command, 0)

        def prometheus(_endpoint, _auth, query, start, end):
            queries.append((query, start, end))
            if "m8_docker_container_" in query:
                labels = {"compose_project": "m8-test", "compose_service": "backend", "container_name": "m8-backend"}
                value = "24" if "cpu_percent" in query else "4096"
            else:
                labels, value = {"outcome": "accepted", "retried": "false"}, "13"
            points = [[stamp, value] for stamp in range(start, end + 1, 5)]
            if sparse and "notification_completed" in query:
                leak = json.loads(env["K6_CLIENT_POOL"])[0]["token"] if "K6_CLIENT_POOL" in env else APP["K6_QR_TOKEN"]
                return [{"metric": {"outcome": leak, "retried": "false"}, "values": points}]
            return [{"metric": labels, "values": points}]

        calls, queries, snapshots = [], [], []
        stdout, stderr = io.StringIO(), io.StringIO()
        env = {"PATH": "/usr/bin", **APP, "PERF_VUS": "99", "PERF_RAMP_UP_SECONDS": "1",
               "PERF_STEADY_SECONDS": "broken", "PERF_RAMP_DOWN_SECONDS": "1", "K6_VUS": "2",
               "K6_OUT": "somewhere", "HTTP_PROXY": "http://proxy.invalid", **(ambient or {})}
        ticks = [START - 1, *(stamp for i in range(4) for stamp in (START + 135 * i, START + 65 + 135 * i)),
                 START + 535]
        with (tempfile.TemporaryDirectory() as directory, contextlib.chdir(directory),
              patch.dict(os.environ, env, clear=True), contextlib.redirect_stdout(stdout),
              contextlib.redirect_stderr(stderr), patch.object(run_suite, "datetime") as clock,
              patch.object(run.subprocess, "run", side_effect=subprocess_run),
              patch.object(run, "sleep") as wait, patch.object(run, "fetch_range", side_effect=prometheus)):
            clock.now.side_effect = [datetime.fromtimestamp(stamp, timezone.utc) for stamp in ticks]
            code = run_suite.main([])
            reports = list(Path.cwd().glob("k6-mixed-*/report.json"))
            self.assertEqual(len(reports), 1)
            self.assertEqual(sorted(p.name for p in reports[0].parent.iterdir()), ["report.json"])
            report = json.loads(reports[0].read_text())
        return code, report, calls, queries, snapshots, wait, stdout.getvalue(), stderr.getvalue()

    def test_fixed_sequential_campaign_records_progress_measurements_and_deltas(self):
        code, report, calls, queries, snapshots, wait, stdout, stderr = self.invoke(PROM)
        self.assertEqual((code, report["status"], stderr), (0, "complete", ""))
        self.assertEqual((report["scenario"], report["levels_vus"], report["durations_seconds"]),
                         ("mixed", LEVELS, PROFILE))
        self.assertEqual(report["window_utc"], {"started_at": "2023-11-14T22:13:19+00:00",
                                               "finished_at": "2023-11-14T22:22:15+00:00"})
        self.assertEqual([level["vus"] for level in report["levels"]], LEVELS)
        for index, (level, (command, env, timeout), snapshot) in enumerate(zip(report["levels"], calls, snapshots, strict=True)):
            vus = LEVELS[index]
            self.assertEqual((command[:2], Path(command[-1]).name, timeout), (["k6", "run"], "mixed.js", 95))
            self.assertEqual(env, {**APP, "PATH": "/usr/bin", "PERF_VUS": str(vus),
                                   "PERF_RAMP_UP_SECONDS": "10", "PERF_STEADY_SECONDS": "45", "PERF_RAMP_DOWN_SECONDS": "10"})
            self.assertEqual(snapshot["status"], "in_progress")
            self.assertEqual(snapshot["levels"], report["levels"][:index])
            self.assertEqual(level["status"], "complete")
            start = START + 135 * index
            self.assertEqual(level["window_utc"], {
                key: datetime.fromtimestamp(stamp, timezone.utc).isoformat()
                for key, stamp in (("started_at", start), ("finished_at", start + 65))
            })
            errors = (25, 50, 100, 75)[index]
            http = level["k6"]["plateau"]
            self.assertEqual(http, {"requests": 100, "attempted_per_second": 100 / 45,
                                    "successful_per_second": (100 - errors) / 45, "error_percent": errors,
                                    "http_latency_ms": {"avg": 10, "med": 8, "p90": 15, "p95": 20 * (index + 1), "p99": 40}})
            self.assertEqual(level["k6"]["journey_completed_percent"], 100 - errors)
            delta = level["delta_vs_50"]
            self.assertEqual((delta["p95_ms"], delta["http_error_percentage_points"]), (20 * index, errors - 25))
            self.assertAlmostEqual(delta["successful_per_second"], (25 - errors) / 45)
            metrics = level["telemetry"]["metrics"]
            self.assertEqual({k: v["series"][0]["points"][0][1] for k, v in metrics.items()},
                             {"cpu": 24, "memory": 4096, "qr": 13, "notifications": 13})
            self.assertEqual(queries[index * 4:(index + 1) * 4], [
                ('last_over_time(m8_docker_container_cpu_percent{compose_project="m8-test"}[30s])', start, start + 65),
                ('last_over_time(m8_docker_container_memory_usage_bytes{compose_project="m8-test"}[30s])', start, start + 65),
                ('sum by (outcome) (last_over_time(m8_qr_completed_total{service_name="m8-test-backend"}[75s]))',
                 start, start + 130),
                ('sum by (outcome, retried) (last_over_time(m8_notification_completed_total{service_name="m8-test-backend"}[75s]))',
                 start, start + 130),
            ])
        self.assertEqual([call.args for call in wait.call_args_list], [(65,)] * 4)
        for key in ("K6_QR_TOKEN", "K6_SERVICE_TOKEN", "K6_NOTIFICATION_TOKEN", "K6_PROMETHEUS_USER", "K6_PROMETHEUS_TOKEN"):
            self.assertNotIn((APP | PROM)[key], repr((report, stdout, stderr, [args for args, _, _ in calls])))

    def test_client_pool_replaces_single_identity_without_entering_report(self):
        pool = json.dumps([{"clientId": "test-passenger-1", "token": "fixture-pool-secret"}])
        code, report, calls, _, _, _, stdout, stderr = self.invoke(
            {**PROM, "K6_CLIENT_POOL": pool, "CLIENT_ID": "", "K6_QR_TOKEN": ""}, sparse=True)
        self.assertEqual((code, report["status"], len(calls)), (1, "partial", 4))
        for args, env, _ in calls:
            self.assertEqual(env["K6_CLIENT_POOL"], pool)
            self.assertNotIn("CLIENT_ID", env)
            self.assertNotIn("K6_QR_TOKEN", env)
            self.assertNotIn(pool, args)
        self.assertNotIn("fixture-pool-secret", repr((report, stdout, stderr)))
        self.assertEqual(report["levels"][0]["telemetry"]["metrics"]["notifications"]["series"], [])

    def test_absent_or_incomplete_telemetry_is_partial_not_zero(self):
        for env, sparse, evidence_status in (({}, False, "not_configured"), (PROM, True, "partial")):
            with self.subTest(sparse=sparse):
                code, report, calls, queries, _, wait, stdout, stderr = self.invoke(env, sparse=sparse)
                self.assertEqual((code, report["status"], len(calls)), (1, "partial", 4))
                for level in report["levels"]:
                    self.assertEqual(level["telemetry"]["status"], evidence_status)
                    if sparse:
                        self.assertEqual(level["telemetry"]["metrics"]["notifications"]["series"], [])
                self.assertNotIn(APP["K6_QR_TOKEN"], repr((report, stdout, stderr)))
                if not env:
                    self.assertEqual(queries, [])
                    wait.assert_not_called()

    def test_missing_journey_summary_is_partial_even_when_http_and_telemetry_exist(self):
        code, report, calls, *_ = self.invoke(PROM, omit_journey=True)
        self.assertEqual((code, report["status"], len(calls)), (1, "partial", 4))
        self.assertIsNone(report["levels"][0]["k6"]["journey_completed_percent"])

    def test_k6_failure_stops_and_preserves_previous_levels(self):
        for failure_index in (0, 1):
            with self.subTest(failure_index=failure_index):
                code, report, calls, queries, *_ = self.invoke(PROM, fail_index=failure_index)
                self.assertEqual((code, report["status"], len(calls)), (1, "failed", failure_index + 1))
                self.assertEqual([item["status"] for item in report["levels"]], ["complete"] * failure_index + ["failed"])
                self.assertIsNone(report["levels"][-1]["k6"]["exit_code"])
                self.assertEqual(len(queries), 4 * failure_index)

    def test_invalid_target_credentials_and_cli_overrides_stop_before_side_effects(self):
        cases = [({"BASE_URL": url}, [], "BASE_URL") for url in (
            "", "http://example.invalid", "http://127.0.0.1.example.invalid", "http://user:secret@localhost:3000",
            "http://localhost:3000?secret", "http://localhost:3000/v1", "http://localhost:3000#secret",
            "http://localhost:0", "http://127.0.0.256", "https://[::2]", "http://127.0.1", "http://localhost\t:3000",
        )]
        cases += [({key: " \t "}, [], key) for key in APP if key != "BASE_URL"]
        cases += [({}, [flag, "9"], "unrecognized arguments") for flag in ("--vus", "--duration", "--iterations")]
        for overrides, argv, message in cases:
            with self.subTest(overrides=overrides, argv=argv), tempfile.TemporaryDirectory() as directory:
                stdout, stderr = io.StringIO(), io.StringIO()
                with (contextlib.chdir(directory), patch.dict(os.environ, {**APP, **PROM, **overrides}, clear=True),
                      patch.object(run, "run_k6") as k6, patch.object(run, "telemetry") as telemetry,
                      contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr), self.assertRaises(SystemExit) as exc):
                    run_suite.main(argv)
                self.assertEqual((exc.exception.code, stdout.getvalue()), (2, ""))
                self.assertIn(message, stderr.getvalue())
                self.assertNotIn("secret", stderr.getvalue())
                self.assertEqual(list(Path(directory).iterdir()), [])
                k6.assert_not_called()
                telemetry.assert_not_called()

    def test_localhost_is_pinned_to_a_numeric_loopback(self):
        _, _, calls, *_ = self.invoke({"BASE_URL": "http://localhost:9000/"})
        self.assertEqual({env["BASE_URL"] for _, env, _ in calls}, {"http://127.0.0.1:9000"})
