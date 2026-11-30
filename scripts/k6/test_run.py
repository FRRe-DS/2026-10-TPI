import base64
import contextlib
from datetime import datetime, timezone
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import run


METRICS = {
    "plateau_requests": {"count": 100, "rate": 9},
    "plateau_errors": {"passes": 25, "fails": 75, "value": 0.25},
    "plateau_latency": {"avg": 10, "med": 8, "p(90)": 15, "p(95)": 20, "p(99)": 40},
}
PROM = {
    "K6_PROMETHEUS_URL": "https://prom.example.invalid/prometheus",
    "K6_PROMETHEUS_USER": "reader-only-123",
    "K6_PROMETHEUS_TOKEN": "read-key-456",
    "K6_COMPOSE_PROJECT": "m8-test",
    "K6_OTEL_SERVICE_NAME": "m8-test-backend",
}


class RunTests(unittest.TestCase):
    def invoke(self, scenario="qr", metrics=METRICS, extra_env=None, prom_status=200, full_range=False,
               transform_cpu=None):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fake = root / "k6"
            fake.write_text(f"#!{sys.executable}\n" + """import json, os, sys
from pathlib import Path
summary = sys.argv[sys.argv.index('--summary-export') + 1]
Path(summary).write_text(json.dumps({'metrics': """ + repr(metrics) + """}))
Path(__file__).with_name('child.json').write_text(json.dumps([sys.argv[1:], dict(os.environ)]))
""", encoding="utf-8")
            fake.chmod(0o700)
            report = root / "result.json"
            env = {"PATH": str(root), "ACCESS_TOKEN": "m8-token", "CLIENT_ID": "client-test",
                   "RECIPIENT_ID": "test@example.invalid", "RETRY_RECIPIENT_ID": "retry@example.invalid",
                   "PERF_VUS": "1000", "PERF_STEADY_SECONDS": "20", **(extra_env or {})}
            queries = []

            def request(method, target, *, headers):
                self.assertEqual(method, "GET")
                self.assertEqual(urlsplit(target).path, "/prometheus/api/v1/query_range")
                self.assertEqual(headers["Authorization"], "Basic " + base64.b64encode(
                    b"reader-only-123:read-key-456").decode())
                queries.append(parse_qs(urlsplit(target).query))

            def read(_maximum):
                params = queries[-1]
                start, end, step = (int(params[key][0]) for key in ("start", "end", "step"))
                points = ([[stamp, "0"] for stamp in range(start, end + 1, step)] if full_range
                          else [[start, "0"], [end, "NaN"]])
                query = params["query"][0]
                if "m8_docker_" in query:
                    labels = {"compose_project": "m8-test", "compose_service": "backend", "container_name": "m8-backend"}
                else:
                    labels = {"outcome": "generated"} if scenario == "qr" else {"outcome": "accepted", "retried": "false"}
                labels["debug"] = PROM["K6_PROMETHEUS_TOKEN"]
                result = [] if not full_range and "memory" in query else [{"metric": labels, "values": points}]
                if transform_cpu and "cpu_percent" in query:
                    result = transform_cpu(labels, points)
                return json.dumps({"status": "success", "data": {"resultType": "matrix", "result": result}}).encode()

            output = io.StringIO()
            with (patch.dict(os.environ, env, clear=True), contextlib.redirect_stdout(output),
                  patch("run.sleep") as wait, patch("run.HTTPSConnection") as connection,
                  patch("run.datetime") as clock):
                clock.now.side_effect = [datetime.fromtimestamp(stamp, timezone.utc) for stamp in (100, 120)]
                connection.return_value.request.side_effect = request
                response = connection.return_value.getresponse.return_value
                response.status = prom_status
                response.read.side_effect = read
                self.assertEqual(run.main([scenario, "50", "--report", str(report)]), 0)
            child_args, child_env = json.loads((root / "child.json").read_text())
            return json.loads(report.read_text()), output.getvalue(), child_args, child_env, queries, wait

    def test_local_report_uses_plateau_denominator_and_forwards_app_inputs(self):
        report, output, args, env, queries, wait = self.invoke()
        self.assertEqual(report["durations_seconds"], {"ramp_up": 10, "steady": 20, "ramp_down": 10})
        self.assertEqual(report["k6"]["plateau"], {
            "requests": 100, "attempted_per_second": 5, "successful_per_second": 3.75,
            "error_percent": 25, "http_latency_ms": {"avg": 10, "med": 8, "p90": 15, "p95": 20, "p99": 40},
        })
        self.assertEqual((report["status"], report["telemetry"]["status"]), ("partial", "not_configured"))
        self.assertIn("partial", output)
        self.assertEqual((args[0], Path(args[-1]).name), ("run", "qr.js"))
        self.assertIn("--summary-export", args)
        self.assertIn("--no-usage-report", args)
        self.assertEqual((env["PERF_VUS"], env["PERF_STEADY_SECONDS"]), ("50", "20"))
        self.assertEqual((env["BASE_URL"], env["ACCESS_TOKEN"], env["CLIENT_ID"]),
                         ("http://localhost:3000", "m8-token", "client-test"))
        self.assertEqual(queries, [])
        wait.assert_not_called()

    def test_no_plateau_samples_are_null(self):
        report, *_ = self.invoke(metrics={})
        self.assertEqual(report["k6"]["status"], "incomplete")
        plateau = report["k6"]["plateau"]
        self.assertTrue(all(v is None for k, v in plateau.items() if k != "http_latency_ms"))
        self.assertTrue(all(v is None for v in plateau["http_latency_ms"].values()))

    def test_https_evidence_has_scoped_series_and_no_query_secrets(self):
        report, output, args, env, queries, wait = self.invoke("notifications", extra_env={
            **PROM, "GRAFANA_TOKEN": PROM["K6_PROMETHEUS_TOKEN"], "BASE_URL": "http://localhost:4000",
        })
        query_text = " ".join(q["query"][0] for q in queries)
        self.assertIn('m8_docker_container_cpu_percent{compose_project="m8-test"}', query_text)
        self.assertIn('m8_notification_completed_total{service_name="m8-test-backend"}', query_text)
        self.assertIn("sum by (outcome, retried)", query_text)
        self.assertEqual((Path(args[-1]).name, env["RECIPIENT_ID"], env["RETRY_RECIPIENT_ID"], env["BASE_URL"]),
                         ("notifications.js", "test@example.invalid", "retry@example.invalid", "http://localhost:4000"))
        evidence = report["telemetry"]["metrics"]
        self.assertEqual(evidence["memory"]["status"], "missing")
        self.assertEqual(evidence["module"]["series"][0]["labels"], {"outcome": "accepted", "retried": "false"})
        self.assertEqual(evidence["module"]["series"][0]["points"], [[int(queries[-1]["start"][0]), 0]])
        self.assertEqual(evidence["module"]["coverage"]["observed_steps"], 1)
        self.assertEqual(report["status"], "partial")
        for secret in (PROM["K6_PROMETHEUS_USER"], PROM["K6_PROMETHEUS_TOKEN"]):
            self.assertNotIn(secret, repr((report, output, args, env)))
        wait.assert_called_once()

    def test_complete_requires_all_three_series_and_k6(self):
        report, *_ = self.invoke(extra_env=PROM, full_range=True)
        self.assertEqual(report["status"], "complete")
        for row in report["telemetry"]["metrics"].values():
            self.assertEqual(row["status"], "observed")
            self.assertEqual(row["coverage"]["observed_steps"], row["coverage"]["expected_steps"])
        report, _, _, _, queries, _ = self.invoke(extra_env={**PROM, "K6_COMPOSE_PROJECT": ""}, full_range=True)
        self.assertEqual(report["status"], "partial")
        self.assertEqual(len(queries), 1)
        self.assertIn('m8_qr_completed_total{service_name="m8-test-backend"}', queries[0]["query"][0])
        self.assertEqual(report["telemetry"]["metrics"]["cpu"]["status"], "not_configured")

    def test_credentials_embedded_in_allowed_labels_are_not_written(self):
        def with_sensitive_label(labels, points):
            return [{"metric": labels, "values": points}, *(
                {"metric": {**labels, "container_name": f"prefix-{PROM[key]}-suffix"}, "values": points}
                for key in ("K6_PROMETHEUS_USER", "K6_PROMETHEUS_TOKEN")
            )]

        report, output, *_ = self.invoke(extra_env=PROM, full_range=True, transform_cpu=with_sensitive_label)
        for key in ("K6_PROMETHEUS_USER", "K6_PROMETHEUS_TOKEN"):
            self.assertNotIn(PROM[key], json.dumps(report))
            self.assertNotIn(PROM[key], output)
        cpu = report["telemetry"]["metrics"]["cpu"]
        self.assertEqual([row["labels"]["container_name"] for row in cpu["series"]], ["m8-backend"])
        self.assertEqual((cpu["status"], report["status"]), ("partial", "partial"))

    def test_complementary_container_samples_do_not_make_coverage_complete(self):
        def split_samples(labels, points):
            return [
                {"metric": labels, "values": points[::2]},
                {"metric": {**labels, "container_name": "m8-redis"}, "values": points[1::2]},
            ]

        report, *_ = self.invoke(extra_env=PROM, full_range=True, transform_cpu=split_samples)
        cpu = report["telemetry"]["metrics"]["cpu"]
        self.assertEqual((cpu["status"], report["status"]), ("partial", "partial"))
        self.assertEqual([row["coverage"] for row in cpu["series"]], [
            {"observed_steps": 3, "expected_steps": 5},
            {"observed_steps": 2, "expected_steps": 5},
        ])
        self.assertEqual(cpu["coverage"], {"observed_steps": 2, "expected_steps": 5})

    def test_legacy_all_errors_keeps_real_zero_successes(self):
        metrics = {**METRICS, "plateau_errors": {"passes": 100, "fails": 0, "value": 1}}
        report, *_ = self.invoke(metrics=metrics)
        self.assertEqual(report["k6"]["plateau"]["successful_per_second"], 0)
        self.assertEqual(report["k6"]["plateau"]["error_percent"], 100)

    def test_insecure_and_userinfo_urls_do_not_send_requests(self):
        for url in ("http://prom.example.invalid", "https://user:pass@prom.example.invalid"):
            with self.subTest(url=url):
                report, _, _, _, queries, wait = self.invoke(extra_env={**PROM, "K6_PROMETHEUS_URL": url})
                self.assertEqual(report["telemetry"]["status"], "invalid_config")
                self.assertEqual(queries, [])
                wait.assert_not_called()

    def test_redirects_are_not_followed(self):
        report, _, _, _, queries, _ = self.invoke(extra_env=PROM, prom_status=302)
        self.assertEqual(len(queries), 3)
        self.assertTrue(all(m["status"] == "query_failed" for m in report["telemetry"]["metrics"].values()))


if __name__ == "__main__":
    unittest.main()
