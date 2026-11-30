"""Run an existing k6 scenario and save its client and optional backend evidence."""

import argparse
import base64
from contextlib import closing
from datetime import datetime, timezone
from http.client import HTTPException, HTTPSConnection
import json
import math
import os
from pathlib import Path
from queue import Empty, Queue
import subprocess
import tempfile
from threading import Thread
from time import sleep
from urllib.parse import urlencode, urlsplit


SCRIPTS = Path(__file__).resolve().parent
DURATIONS = {"ramp_up": 10, "steady": 45, "ramp_down": 10}
MIXED_TOKENS = ("K6_QR_TOKEN", "K6_SERVICE_TOKEN", "K6_NOTIFICATION_TOKEN")
LATENCIES = {"avg": "avg", "med": "med", "p90": "p(90)", "p95": "p(95)", "p99": "p(99)"}
STEP_SECONDS, EXPORT_WAIT_SECONDS, QUERY_TIMEOUT = 5, 65, 5
MAX_RESPONSE_BYTES = 1024 * 1024


def run_k6(scenario, env, timeout):
    with tempfile.TemporaryDirectory(prefix="m8-k6-") as directory:
        summary = Path(directory) / "summary.json"
        config = Path(directory) / "config.json"
        config.write_text("{}", encoding="utf-8")
        command = ["k6", "run", "--no-usage-report", "--config", str(config),
                   "--summary-export", str(summary), str(SCRIPTS / f"{scenario}.js")]
        try:
            code = subprocess.run(command, env=env, timeout=timeout).returncode
        except (OSError, subprocess.TimeoutExpired):
            return None, None
        try:
            return code, json.loads(summary.read_text(encoding="utf-8"))["metrics"]
        except (OSError, ValueError, KeyError, TypeError):
            return code, None


def plateau_report(metrics, seconds):
    metrics = metrics if isinstance(metrics, dict) else {}

    def metric(name, key):
        series = metrics.get(f"plateau_{name}")
        value = series.get(key) if isinstance(series, dict) else None
        return value if type(value) in (int, float) and 0 <= value < math.inf else None

    count = metric("requests", "count") or None
    # This Rate adds true on failure, so legacy `passes` counts errors.
    errors, successful = metric("errors", "passes"), metric("errors", "fails")
    paired = count is not None and errors is not None and successful is not None and errors + successful == count
    return {
        "requests": count,
        "attempted_per_second": count / seconds if count else None,
        "successful_per_second": successful / seconds if paired else None,
        "error_percent": 100 * errors / count if paired else None,
        "http_latency_ms": {label: metric("latency", key) if count else None for label, key in LATENCIES.items()},
    }


def fetch_range(endpoint, auth, query, start, end):
    params = urlencode({"query": query, "start": start, "end": end, "step": STEP_SECONDS,
                        "timeout": f"{QUERY_TIMEOUT}s"})
    path = f"{endpoint.path.rstrip('/')}/api/v1/query_range?{params}"
    # A direct TLS connection uses certificate verification and never follows redirects.
    with closing(HTTPSConnection(endpoint.hostname, endpoint.port, timeout=QUERY_TIMEOUT)) as connection:
        connection.request("GET", path, headers={"Authorization": f"Basic {auth}"})
        response = connection.getresponse()
        if response.status != 200:
            raise ValueError("unexpected HTTP status")
        body = response.read(MAX_RESPONSE_BYTES + 1)
    if len(body) > MAX_RESPONSE_BYTES:
        raise ValueError("response too large")
    payload = json.loads(body)
    data = payload["data"]
    if payload["status"] != "success" or data["resultType"] != "matrix" or not isinstance(data["result"], list):
        raise ValueError("not a successful matrix")
    return data["result"]


def range_evidence(endpoint, credentials, query, labels, start, end, *, protected=()):
    result = Queue(1)
    expected = (end - start) // STEP_SECONDS + 1

    def fetch():
        try:
            auth = base64.b64encode(":".join(credentials).encode()).decode("ascii")
            secrets = (*credentials, auth, *protected)
            series = []
            counts = []
            for row in fetch_range(endpoint, auth, query, start, end):
                kept = {k: v for k, v in row["metric"].items()
                        if k in labels and isinstance(v, str)
                        and not any(secret and secret in v for secret in secrets)}
                if len(kept) != len(labels):
                    counts.append(0)
                    continue
                points = []
                for stamp, raw in row["values"]:
                    value = float(raw)
                    if start <= stamp <= end and (stamp - start) % STEP_SECONDS == 0 and math.isfinite(value):
                        points.append([stamp, value])
                observed = len({stamp for stamp, _ in points})
                counts.append(observed)
                if points:
                    series.append({"labels": kept, "points": points,
                                   "coverage": {"observed_steps": observed, "expected_steps": expected}})
            result.put((None, series, counts))
        except (OSError, HTTPException, ValueError, KeyError, TypeError, AttributeError, OverflowError):
            result.put(("query_failed", [], []))

    # Bound wall time even if DNS or a slow response outlasts the socket timeout.
    Thread(target=fetch, daemon=True).start()
    try:
        failure, series, counts = result.get(timeout=QUERY_TIMEOUT + 1)
    except Empty:
        failure, series, counts = "query_timeout", [], []
    # A complete series must not hide missing points in another container or outcome.
    observed = min(counts, default=0)
    status = failure or ("observed" if observed == expected else "partial" if series else "missing")
    return {"status": status, "series": series, "coverage": {"observed_steps": observed, "expected_steps": expected},
            "range_epoch_seconds": {"start": start, "end": end, "step": STEP_SECONDS}}


def telemetry(scenario, env, start, end, *, additional_protected=()):
    url, user, token = (env.get(f"K6_PROMETHEUS_{name}", "") for name in ("URL", "USER", "TOKEN"))
    if not any((url, user, token)):
        return {"status": "not_configured"}
    try:
        endpoint = urlsplit(url)
        valid = (endpoint.scheme == "https" and endpoint.hostname and endpoint.username is None
                 and (endpoint.port is None or 0 < endpoint.port <= 65535)
                 and not any(c.isspace() or ord(c) < 32 or c in "?#\\" for c in url))
    except ValueError:
        valid = False
    if not valid or not user or ":" in user or not token:
        return {"status": "invalid_config"}

    project = env.get("K6_COMPOSE_PROJECT")
    service = json.dumps(env.get("K6_OTEL_SERVICE_NAME") or "m8-backend", ensure_ascii=False)
    qr = ("m8_qr_completed_total", "outcome")
    notifications = ("m8_notification_completed_total", "outcome, retried")
    modules = ({"qr": qr, "notifications": notifications} if scenario == "mixed" else
               {"module": qr if scenario == "qr" else notifications})
    protected = tuple(env.get(key, "").strip() for key in MIXED_TOKENS) if scenario == "mixed" else ()
    protected += additional_protected
    print(f"Waiting {EXPORT_WAIT_SECONDS}s for backend telemetry export…", flush=True)
    sleep(EXPORT_WAIT_SECONDS)
    metrics = {}
    for key, name in (("cpu", "cpu_percent"), ("memory", "memory_usage_bytes")):
        if not project:
            metrics[key] = {"status": "not_configured", "series": []}
            continue
        selector = f'compose_project={json.dumps(project, ensure_ascii=False)}'
        labels = ("compose_project", "compose_service", "container_name")
        query = f"last_over_time(m8_docker_container_{name}{{{selector}}}[30s])"
        metrics[key] = range_evidence(endpoint, (user, token), query, labels, start, end, protected=protected)
    for key, (module, groups) in modules.items():
        query = f"sum by ({groups}) (last_over_time({module}{{service_name={service}}}[75s]))"
        metrics[key] = range_evidence(endpoint, (user, token), query, groups.split(", "),
                                      start, end + EXPORT_WAIT_SECONDS, protected=protected)
    status = "observed" if all(m["status"] == "observed" for m in metrics.values()) else "partial"
    return {"status": status, "metrics": metrics}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("scenario", choices=("qr", "notifications"))
    parser.add_argument("vus", type=int, choices=(50, 100, 500, 1000))
    parser.add_argument("--report", type=Path, help="new JSON report path (default: timestamped name in this directory)")
    args = parser.parse_args(argv)
    durations = {}
    # Allowlist child inputs: never inherit Grafana credentials or global k6 scenario overrides.
    env = {key: os.environ[key] for key in ("PATH", "BASE_URL", "ACCESS_TOKEN", "CLIENT_ID", "RECIPIENT_ID",
                                           "RETRY_RECIPIENT_ID") if key in os.environ}
    env.update(PERF_VUS=str(args.vus), BASE_URL=env.get("BASE_URL") or "http://localhost:3000")
    for stage, default in DURATIONS.items():
        name = f"PERF_{stage.upper()}_SECONDS"
        try:
            seconds = int(os.environ.get(name, default))
            if not 1 <= seconds <= 2**53 - 1:
                raise ValueError
        except ValueError:
            parser.error(f"{name} must be a positive integer in seconds")
        durations[stage], env[name] = seconds, str(seconds)

    started = datetime.now(timezone.utc)
    path = args.report or Path(f"k6-{args.scenario}-{args.vus}-{started:%Y%m%dT%H%M%S%fZ}.json")
    try:
        handle = path.open("x", encoding="utf-8")
    except OSError:
        parser.error("cannot create report; choose a new path in an existing, writable directory")
    with handle:
        code, metrics = run_k6(args.scenario, env, sum(durations.values()) + 30)
        finished = datetime.now(timezone.utc)
        plateau = plateau_report(metrics, durations["steady"])
        measured = code == 0 and plateau["error_percent"] is not None and None not in plateau["http_latency_ms"].values()
        if code is None:
            print("Could not run k6 or the load run timed out. Check that k6 is installed and on PATH.")
        evidence = (telemetry(args.scenario, os.environ, int(started.timestamp()), int(finished.timestamp()))
                    if code == 0 else {"status": "not_collected"})
        status = "complete" if measured and evidence["status"] == "observed" else "partial"
        report = {
            "status": status, "scenario": args.scenario, "vus": args.vus, "durations_seconds": durations,
            "window_utc": {"started_at": started.isoformat(), "finished_at": finished.isoformat()},
            "k6": {"status": "measured" if measured else "incomplete", "exit_code": code, "plateau": plateau},
            "telemetry": evidence,
        }
        json.dump(report, handle, indent=2, allow_nan=False)
        handle.write("\n")
    print(f"{args.scenario} · {args.vus} VUs · plateau {durations['steady']}s: {json.dumps(plateau)}")
    if "metrics" in evidence:
        print("Backend telemetry: " + ", ".join(f"{key}: {m['status']}" for key, m in evidence["metrics"].items()))
    print(f"Report {status} (k6: {report['k6']['status']}; telemetry: {evidence['status']}): {path}")
    return 0 if code == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
