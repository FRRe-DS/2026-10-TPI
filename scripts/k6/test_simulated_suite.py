import contextlib
import io
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from urllib.request import ProxyHandler, Request, build_opener

import run
import run_suite
from test_run import METRICS


def journey(env, client):
    opener = build_opener(ProxyHandler({}))
    credential = {"client": client["token"], "service": env["K6_SERVICE_TOKEN"],
                  "operator": env["K6_NOTIFICATION_TOKEN"]}

    def request(path, actor, body=None):
        headers = {"Authorization": f"Bearer {credential[actor]}"}
        if body is not None:
            headers["Content-Type"] = "application/json"
        req = Request(env["BASE_URL"] + "/api/v1" + path,
                      data=None if body is None else json.dumps(body).encode(), headers=headers)
        with opener.open(req, timeout=2) as response:
            return response.status, json.load(response)

    _, qr = request(f"/viajes/{client['clientId']}/qr", "client", {
        "clienteId": client["clientId"], "validezSegundos": 30,
    })
    trip = qr["viajeId"]
    validated, _ = request("/qr/validaciones", "service", {"token": qr["token"], "viajeId": trip})
    queued, notice = request("/notificaciones", "operator", {
        "destinatarioId": client["clientId"], "canal": "EMAIL", "rol": "CLIENTE",
        "recipient": f"k6+{trip}@example.invalid", "referencia": {"tipo": "VIAJE", "id": trip},
    })
    found, detail = request(f"/notificaciones/{notice['notificacionId']}", "operator")
    return (validated, queued, found), detail


class SimulatedSuiteTests(unittest.TestCase):
    def test_all_levels_run_locally_with_resources_and_module_metrics(self):
        for flags, supplied_token in (([], {}), (["--simulate"], {"K6_QR_TOKEN": "unused-secret"})):
            with self.subTest(flags=flags), TemporaryDirectory() as directory, contextlib.chdir(directory):
                seen = []
                tokens = []
                snapshots = []

                def k6(scenario, env, timeout):
                    vus = int(env["PERF_VUS"])
                    pool = json.loads(env["K6_CLIENT_POOL"])
                    seen.append(vus)
                    tokens.extend((pool[0]["token"], env["K6_SERVICE_TOKEN"]))
                    self.assertEqual((scenario, timeout, len({user["clientId"] for user in pool})), ("mixed", 95, vus))
                    self.assertEqual((env["PERF_RAMP_UP_SECONDS"], env["PERF_STEADY_SECONDS"], env["PERF_RAMP_DOWN_SECONDS"]),
                                     ("10", "45", "10"))
                    self.assertTrue(env["BASE_URL"].startswith("http://127.0.0.1:"))
                    self.assertEqual(set(env), {"BASE_URL", "PATH", "K6_CLIENT_POOL", "K6_SERVICE_TOKEN",
                                                "K6_NOTIFICATION_TOKEN", "PERF_VUS", "PERF_RAMP_UP_SECONDS",
                                                "PERF_STEADY_SECONDS", "PERF_RAMP_DOWN_SECONDS"})
                    [path] = Path.cwd().glob("k6-mixed-simulated-*/report.json")
                    snapshots.append(json.loads(path.read_text()))
                    for client in (pool[0], pool[-1]):
                        statuses, detail = journey(env, client)
                        self.assertEqual(statuses, (200, 202, 200))
                        self.assertEqual(detail["referencia"]["id"], client["clientId"])
                    latency = {**METRICS["plateau_latency"], "p(95)": vus}
                    return 0, {**METRICS, "plateau_latency": latency, "journey_completed": {"value": 1}}

                output = io.StringIO()
                with (patch.dict(os.environ, {"BASE_URL": "http://example.invalid", "PATH": "/usr/bin",
                                              "K6_ADDRESS": "0.0.0.0:6565", "HTTP_PROXY": "http://proxy.invalid",
                                              "K6_PROMETHEUS_TOKEN": "unused-secret", "K6_OUT": "external-output",
                                              "PERF_VUS": "9", "PERF_STEADY_SECONDS": "1", **supplied_token}, clear=True),
                      patch.object(run, "run_k6", side_effect=k6), patch.object(run, "telemetry") as grafana,
                      contextlib.redirect_stdout(output)):
                    self.assertEqual(run_suite.main(flags), 0)
                    grafana.assert_not_called()
                self.assertEqual(seen, [50, 100, 500, 1000])
                [path] = list(Path.cwd().glob("k6-mixed-simulated-*/report.json"))
                raw = path.read_text()
                report = json.loads(raw)
                self.assertEqual((report["mode"], report["status"]), ("simulation", "complete"))
                self.assertEqual(report["durations_seconds"], {"ramp_up": 10, "steady": 45, "ramp_down": 10})
                self.assertEqual([row["delta_vs_50"]["p95_ms"] for row in report["levels"]], [0, 50, 450, 950])
                for i, (row, snapshot) in enumerate(zip(report["levels"], snapshots, strict=True)):
                    self.assertEqual((snapshot["status"], snapshot["levels"]), ("in_progress", report["levels"][:i]))
                    self.assertEqual(row["k6"]["journey_completed_percent"], 100)
                    self.assertEqual(row["k6"]["plateau"]["attempted_per_second"], 100 / 45)
                    self.assertEqual(row["telemetry"]["source"], "local_simulator_process")
                    metrics = row["telemetry"]["metrics"]
                    self.assertEqual(metrics["qr"], {"generated": 2, "validated": 2})
                    self.assertEqual(metrics["notifications"], {"accepted": 2, "consulted": 2})
                    self.assertGreaterEqual(metrics["cpu_average_percent"], 0)
                    self.assertGreater(metrics["memory_rss_bytes"]["final"], 0)
                self.assertNotIn("unused-secret", raw + output.getvalue())
                for token in tokens:
                    self.assertNotIn(token, raw + output.getvalue())
