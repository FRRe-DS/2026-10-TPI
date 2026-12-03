import base64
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

import run_suite


START = 1700000000
LEVELS = [50, 100, 500, 1000]


def make_jwt(sub="svc-sub-10"):
    header = base64.urlsafe_b64encode(b'{"alg":"RS256"}').decode().rstrip("=")
    payload = base64.urlsafe_b64encode(json.dumps({"sub": sub}).encode()).decode().rstrip("=")
    return f"{header}.{payload}.sig"


def base_metrics(errors=0, p95=20.0, qr_ok=10, qr_total=10, notif_ok=9, notif_retried=1, notif_total=10):
    total_req = 100
    return {
        "plateau_requests": {"count": total_req},
        "plateau_errors": {"passes": errors, "fails": total_req - errors},
        "plateau_latency": {"avg": 10.0, "med": 8.0, "p(90)": 15.0, "p(95)": p95, "p(99)": 40.0, "max": 60.0},
        "journey_completed": {"value": (total_req - errors) / total_req},
        "qr_generation_total": {"count": qr_total},
        "qr_generation_success": {"count": qr_ok},
        "notifications_total": {"count": notif_total},
        "notifications_success": {"count": notif_ok},
        "notifications_retried": {"count": notif_retried},
    }


class RunSuiteTests(unittest.TestCase):
    def test_fetch_token_extracts_access_token_and_sub(self):
        jwt = make_jwt("grupo-10-sub")

        class FakeResponse:
            status = 200

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def read(self, _limit):
                return json.dumps({"access_token": jwt, "expires_in": 300}).encode()

        with patch.object(run_suite.urllib.request, "urlopen", return_value=FakeResponse()) as urlopen:
            token, sub = run_suite.fetch_token()
        self.assertEqual(token, jwt)
        self.assertEqual(sub, "grupo-10-sub")
        req = urlopen.call_args.args[0]
        self.assertEqual(req.full_url, run_suite.DEFAULT_TOKEN_URL)
        self.assertIn(b"client_id=grupo-10", req.data)
        self.assertIn(b"client_secret=c72a9e41-5b83-46d0-a217-8f3c6d905124", req.data)

    def test_module_metrics_and_zero_division_handling(self):
        report = run_suite.module_metrics_report(
            base_metrics(qr_ok=95, qr_total=100, notif_ok=90, notif_retried=5, notif_total=100)
        )
        self.assertEqual(report["qr_generation_success_rate_percent"], 95.0)
        self.assertEqual(report["notification_success_rate_percent"], 90.0)
        self.assertEqual(report["notification_retry_rate_percent"], 5.0)

        empty = run_suite.module_metrics_report(
            base_metrics(qr_ok=0, qr_total=0, notif_ok=0, notif_retried=0, notif_total=0)
        )
        self.assertIsNone(empty["qr_generation_success_rate_percent"])
        self.assertIsNone(empty["notification_success_rate_percent"])
        self.assertIsNone(empty["notification_retry_rate_percent"])

    def test_docker_stats_parsing_and_aggregation(self):
        ndjson = "\n".join([
            json.dumps({"Name": "g10_m8_backend", "CPUPerc": "10.00%", "MemUsage": "128MiB / 2GiB", "MemPerc": "6.25%"}),
            json.dumps({"Name": "g10_m8_backend", "CPUPerc": "30.00%", "MemUsage": "1GiB / 2GiB", "MemPerc": "50.00%"}),
            json.dumps({"Name": "g10_m8_postgres", "CPUPerc": "5.50%", "MemUsage": "512KiB / 2GiB", "MemPerc": "0.02%"}),
        ])
        rows = run_suite.parse_docker_stats_output(ndjson)
        grouped = {}
        for row in rows:
            grouped.setdefault(row["name"], []).append(row)
        agg = run_suite.aggregate_container_samples(grouped)
        self.assertEqual(agg["g10_m8_backend"]["samples"], 2)
        self.assertEqual(agg["g10_m8_backend"]["cpu_percent"], {"avg": 20.0, "max": 30.0})
        self.assertEqual(agg["g10_m8_backend"]["memory_mib"], {"avg": 576.0, "max": 1024.0})
        self.assertEqual(agg["g10_m8_postgres"]["memory_mib"], {"avg": 0.5, "max": 0.5})

    def test_campaign_runs_four_levels_with_fresh_tokens_and_writes_report(self):
        calls = []
        token_calls = 0

        def fake_fetch_token():
            nonlocal token_calls
            token_calls += 1
            return make_jwt(f"sub-{token_calls}"), f"sub-{token_calls}"

        def fake_subprocess_run(command, *, env, timeout):
            idx = len(calls)
            calls.append((command, env, timeout))
            errors = (5, 10, 40, 80)[idx]
            metrics = base_metrics(
                errors=errors,
                p95=20.0 * (idx + 1),
                qr_ok=100 - idx * 5,
                qr_total=100,
                notif_ok=98 - idx * 10,
                notif_retried=2 + idx * 3,
                notif_total=100,
            )
            Path(command[command.index("--summary-export") + 1]).write_text(json.dumps({"metrics": metrics}))
            return CompletedProcess(command, 0)

        class FakeSampler:
            def start(self):
                pass

            def stop(self):
                return {
                    "status": "observed",
                    "containers": {"g10_m8_backend": {"samples": 3, "cpu_percent": {"avg": 12.0, "max": 25.0}}},
                }

        ticks = [START - 1, *(s for i in range(4) for s in (START + 100 * i, START + 65 + 100 * i)), START + 500]
        stdout, stderr = io.StringIO(), io.StringIO()
        with (
            tempfile.TemporaryDirectory() as directory,
            contextlib.chdir(directory),
            patch.dict(os.environ, {"PATH": "/usr/bin"}, clear=True),
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
            patch.object(run_suite, "datetime") as clock,
            patch.object(run_suite, "fetch_token", side_effect=fake_fetch_token),
            patch.object(run_suite, "fetch_operator_token", return_value="operator-token"),
            patch.object(run_suite, "DockerStatsSampler", return_value=FakeSampler()),
            patch.object(run_suite.subprocess, "run", side_effect=fake_subprocess_run),
        ):
            clock.now.side_effect = [datetime.fromtimestamp(t, timezone.utc) for t in ticks]
            code = run_suite.main([])
            reports = list(Path.cwd().glob("k6-report-*/report.json"))
            self.assertEqual(len(reports), 1)
            report = json.loads(reports[0].read_text())

        self.assertEqual((code, report["status"], stderr.getvalue()), (0, "complete", ""))
        self.assertEqual(token_calls, 4)
        self.assertEqual(report["levels_vus"], LEVELS)
        self.assertEqual([lvl["vus"] for lvl in report["levels"]], LEVELS)
        self.assertEqual([lvl["scenario"] for lvl in report["levels"]], ["A · Base", "B · Intermedio", "C · Alto", "D · Extremo"])
        self.assertEqual(calls[0][1]["BASE_URL"], "http://localhost:3000")
        self.assertEqual(calls[0][1]["CLIENT_ID"], "sub-1")
        self.assertEqual(calls[3][1]["CLIENT_ID"], "sub-4")
        self.assertEqual(report["levels"][3]["delta_vs_50"]["p95_ms"], 60.0)
        self.assertEqual(report["levels"][1]["module_metrics"]["notification_retry_rate_percent"], 5.0)
        self.assertEqual(report["levels"][0]["resources"]["status"], "observed")
        self.assertIn("Resumen de campaña k6:", stdout.getvalue())

    def test_smoke_mode_runs_single_iteration_without_report(self):
        stdout, stderr = io.StringIO(), io.StringIO()
        with (
            tempfile.TemporaryDirectory() as directory,
            contextlib.chdir(directory),
            patch.object(run_suite, "fetch_token", return_value=(make_jwt(), "sub-smoke")),
            patch.object(run_suite, "fetch_operator_token", return_value="operator-token"),
            patch.object(run_suite, "run_k6", return_value=(0, base_metrics())) as k6_mock,
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
        ):
            code = run_suite.main(["--smoke"])
            files = list(Path.cwd().iterdir())
        self.assertEqual((code, files, stderr.getvalue()), (0, [], ""))
        self.assertNotIn("PERF_VUS", k6_mock.call_args.args[0])
        self.assertIn("Smoke passed:", stdout.getvalue())


if __name__ == "__main__":
    unittest.main()
