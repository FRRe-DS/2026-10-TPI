"""Run the 4-level k6 load campaign against the running M8 compose stack and Keycloak."""

import argparse
import base64
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from threading import Event, Thread
import urllib.error
import urllib.parse
import urllib.request


SCRIPTS = Path(__file__).resolve().parent
REPO_ROOT = SCRIPTS.parent.parent
COMPOSE_FILE = REPO_ROOT / "docker-compose.yml"

SCENARIOS = (
    ("A · Base", 50),
    ("B · Intermedio", 100),
    ("C · Alto", 500),
    ("D · Extremo", 1000),
)
DURATIONS = {"ramp_up": 10, "steady": 45, "ramp_down": 10}
LATENCIES = {"avg": "avg", "med": "med", "p90": "p(90)", "p95": "p(95)", "p99": "p(99)", "max": "max"}

DEFAULT_BASE_URL = "http://localhost:3000"
DEFAULT_TOKEN_URL = "http://localhost:8080/realms/ds-2026-realm/protocol/openid-connect/token"
DEFAULT_CLIENT_ID = "grupo-10"
DEFAULT_CLIENT_SECRET = "c72a9e41-5b83-46d0-a217-8f3c6d905124"

SIZE_UNITS = {
    "B": 1,
    "kB": 1000,
    "KB": 1000,
    "MB": 1000**2,
    "GB": 1000**3,
    "TB": 1000**4,
    "KiB": 1024,
    "MiB": 1024**2,
    "GiB": 1024**3,
    "TiB": 1024**4,
}


def resolve_durations(environ=None):
    source = os.environ if environ is None else environ
    durations = {}
    for stage, default in DURATIONS.items():
        name = f"PERF_{stage.upper()}_SECONDS"
        raw = source.get(name, "").strip()
        if not raw:
            durations[stage] = default
            continue
        try:
            seconds = int(raw)
        except ValueError:
            raise ValueError(f"{name} must be a positive integer in seconds") from None
        if seconds < 1:
            raise ValueError(f"{name} must be a positive integer in seconds")
        durations[stage] = seconds
    return durations


def decode_jwt_sub(token):
    parts = token.split(".")
    if len(parts) < 2 or not parts[1]:
        return "k6-client"
    try:
        padded = parts[1] + "=" * (-len(parts[1]) % 4)
        claims = json.loads(base64.urlsafe_b64decode(padded))
        sub = claims.get("sub") if isinstance(claims, dict) else None
        return sub.strip() if isinstance(sub, str) and sub.strip() else "k6-client"
    except (ValueError, json.JSONDecodeError):
        return "k6-client"


def request_token(form, token_url=None):
    url = (token_url or os.environ.get("KEYCLOAK_TOKEN_URL") or DEFAULT_TOKEN_URL).strip()
    body = urllib.parse.urlencode(form).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={"Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as response:
            if response.status != 200:
                raise RuntimeError(f"Keycloak returned HTTP {response.status}")
            payload = json.loads(response.read(64 * 1024).decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"Keycloak token request failed with HTTP {exc.code}") from None
    except (OSError, urllib.error.URLError, ValueError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"Could not obtain Keycloak token: {exc}") from None

    token = payload.get("access_token") if isinstance(payload, dict) else None
    if not isinstance(token, str) or not token.strip():
        raise RuntimeError("Keycloak response did not contain access_token")
    return token.strip()


def fetch_token(token_url=None, client_id=None, client_secret=None):
    cid = (client_id or os.environ.get("KEYCLOAK_CLIENT_ID") or DEFAULT_CLIENT_ID).strip()
    secret = (client_secret or os.environ.get("KEYCLOAK_CLIENT_SECRET") or DEFAULT_CLIENT_SECRET).strip()
    token = request_token({
        "grant_type": "client_credentials",
        "client_id": cid,
        "client_secret": secret,
    }, token_url)
    return token, decode_jwt_sub(token)


def fetch_operator_token():
    """POST /notificaciones solo admite OPERADOR: la cuenta de servicio no alcanza."""
    username = os.environ.get("KEYCLOAK_OPERATOR_USERNAME") or "operador1"
    return request_token({
        "grant_type": "password",
        "client_id": os.environ.get("KEYCLOAK_OPERATOR_CLIENT_ID") or "m6-desarrollo",
        "username": username,
        "password": os.environ.get("KEYCLOAK_OPERATOR_PASSWORD") or f"{username}-contrasena-de-desarrollo",
    })


def parse_percent(raw):
    if not isinstance(raw, str):
        return None
    match = re.fullmatch(r"\s*([0-9]+(?:\.[0-9]+)?)%\s*", raw)
    if not match:
        return None
    value = float(match.group(1))
    return value if math.isfinite(value) else None


def parse_size_mib(raw):
    if not isinstance(raw, str):
        return None
    match = re.fullmatch(r"\s*([0-9]+(?:\.[0-9]+)?)\s*([A-Za-z]+)\s*", raw)
    if not match or match.group(2) not in SIZE_UNITS:
        return None
    size_bytes = float(match.group(1)) * SIZE_UNITS[match.group(2)]
    if not math.isfinite(size_bytes):
        return None
    return size_bytes / (1024**2)


def parse_docker_stats_output(output):
    stripped = output.strip()
    if not stripped:
        return []
    if stripped.startswith("["):
        rows = json.loads(stripped)
    else:
        rows = [json.loads(line) for line in stripped.splitlines() if line.strip()]
    parsed = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        name = row.get("Name")
        if not isinstance(name, str) or not name.strip():
            continue
        mem_parts = str(row.get("MemUsage", "")).split("/")
        mem_used_mib = parse_size_mib(mem_parts[0]) if len(mem_parts) >= 1 else None
        parsed.append({
            "name": name.strip(),
            "cpu_percent": parse_percent(row.get("CPUPerc")),
            "memory_mib": mem_used_mib,
            "memory_percent": parse_percent(row.get("MemPerc")),
        })
    return parsed


def aggregate_container_samples(samples_by_container):
    def stats_summary(values):
        if not values:
            return None
        return {
            "avg": round(sum(values) / len(values), 2),
            "max": round(max(values), 2),
        }

    containers = {}
    for name in sorted(samples_by_container):
        rows = samples_by_container[name]
        cpus = [r["cpu_percent"] for r in rows if r["cpu_percent"] is not None]
        mems = [r["memory_mib"] for r in rows if r["memory_mib"] is not None]
        mem_pcts = [r["memory_percent"] for r in rows if r["memory_percent"] is not None]
        containers[name] = {
            "samples": len(rows),
            "cpu_percent": stats_summary(cpus),
            "memory_mib": stats_summary(mems),
            "memory_percent": stats_summary(mem_pcts),
        }
    return containers


class DockerStatsSampler:
    """Sample CPU and memory of already-running Compose containers without creating any."""

    def __init__(self, compose_file=COMPOSE_FILE, interval=5):
        self.compose_file = Path(compose_file)
        self.interval = interval
        self._stop = Event()
        self._samples = {}
        self._container_ids = []
        self._thread = None

    def _discover_containers(self):
        if not self.compose_file.is_file():
            return []
        try:
            proc = subprocess.run(
                ["docker", "compose", "-f", str(self.compose_file), "ps", "-q", "--status", "running"],
                capture_output=True,
                text=True,
                timeout=10,
            )
            if proc.returncode != 0:
                return []
            return [line.strip() for line in proc.stdout.splitlines() if line.strip()]
        except (OSError, subprocess.SubprocessError):
            return []

    def _sample_once(self):
        if not self._container_ids:
            return
        try:
            proc = subprocess.run(
                ["docker", "stats", "--no-stream", "--format", "json", *self._container_ids],
                capture_output=True,
                text=True,
                timeout=10,
            )
            if proc.returncode != 0:
                return
            for row in parse_docker_stats_output(proc.stdout):
                self._samples.setdefault(row["name"], []).append(row)
        except (OSError, subprocess.SubprocessError, ValueError):
            return

    def _loop(self):
        while not self._stop.is_set():
            self._sample_once()
            self._stop.wait(self.interval)

    def start(self):
        self._container_ids = self._discover_containers()
        if not self._container_ids:
            return
        self._thread = Thread(target=self._loop, daemon=True)
        self._thread.start()

    def stop(self):
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=12)
        containers = aggregate_container_samples(self._samples)
        return {
            "status": "observed" if containers else "unavailable",
            "containers": containers,
        }


def run_k6(env, timeout):
    with tempfile.TemporaryDirectory(prefix="m8-k6-") as directory:
        summary = Path(directory) / "summary.json"
        config = Path(directory) / "config.json"
        config.write_text("{}", encoding="utf-8")
        command = [
            "k6", "run", "--no-usage-report",
            "--config", str(config),
            "--summary-export", str(summary),
            str(SCRIPTS / "mixed.js"),
        ]
        try:
            code = subprocess.run(command, env=env, timeout=timeout).returncode
        except (OSError, subprocess.TimeoutExpired):
            return None, None
        try:
            return code, json.loads(summary.read_text(encoding="utf-8"))["metrics"]
        except (OSError, ValueError, KeyError, TypeError):
            return code, None


def _metric_value(metrics, series_name, key):
    series = metrics.get(series_name) if isinstance(metrics, dict) else None
    value = series.get(key) if isinstance(series, dict) else None
    return value if type(value) in (int, float) and 0 <= value < math.inf else None


def plateau_report(metrics, seconds):
    count = _metric_value(metrics, "plateau_requests", "count") or None
    # plateau_errors adds `true` on failure, so k6 `passes` counts errors and `fails` counts successes.
    errors = _metric_value(metrics, "plateau_errors", "passes")
    successful = _metric_value(metrics, "plateau_errors", "fails")
    paired = count is not None and errors is not None and successful is not None and errors + successful == count
    return {
        "requests": count,
        "attempted_per_second": count / seconds if count else None,
        "successful_per_second": successful / seconds if paired else None,
        "error_percent": 100 * errors / count if paired else None,
        "http_latency_ms": {
            label: _metric_value(metrics, "plateau_latency", key) if count else None
            for label, key in LATENCIES.items()
        },
    }


def module_metrics_report(metrics):
    qr_total = _metric_value(metrics, "qr_generation_total", "count")
    qr_success = _metric_value(metrics, "qr_generation_success", "count")
    notif_total = _metric_value(metrics, "notifications_total", "count")
    notif_success = _metric_value(metrics, "notifications_success", "count")
    notif_retried = _metric_value(metrics, "notifications_retried", "count")

    def rate(part, total):
        if part is None or total is None or total == 0:
            return None
        return 100 * part / total

    return {
        "notifications_total": notif_total,
        "notifications_successful": notif_success,
        "notification_success_rate_percent": rate(notif_success, notif_total),
        "notifications_retried": notif_retried,
        "notification_retry_rate_percent": rate(notif_retried, notif_total),
        "qr_generation_total": qr_total,
        "qr_generated_successful": qr_success,
        "qr_generation_success_rate_percent": rate(qr_success, qr_total),
    }


def journey_percent(metrics):
    value = _metric_value(metrics, "journey_completed", "value")
    return 100 * value if value is not None and value <= 1 else None


def compare(level, baseline):
    def delta(value, base):
        return value - base if value is not None and base is not None else None

    lp, bp = level["k6"]["plateau"], baseline["k6"]["plateau"]
    lm, bm = level["module_metrics"], baseline["module_metrics"]
    return {
        "p95_ms": delta(lp["http_latency_ms"]["p95"], bp["http_latency_ms"]["p95"]),
        "successful_per_second": delta(lp["successful_per_second"], bp["successful_per_second"]),
        "http_error_percentage_points": delta(lp["error_percent"], bp["error_percent"]),
        "notification_success_rate_pp": delta(
            lm["notification_success_rate_percent"], bm["notification_success_rate_percent"]
        ),
        "notification_retry_rate_pp": delta(
            lm["notification_retry_rate_percent"], bm["notification_retry_rate_percent"]
        ),
        "qr_generation_success_rate_pp": delta(
            lm["qr_generation_success_rate_percent"], bm["qr_generation_success_rate_percent"]
        ),
    }


def build_k6_env(base_url, token, operator_token, client_id, durations, vus=None):
    env = {key: os.environ[key] for key in ("PATH",) if key in os.environ}
    env["BASE_URL"] = base_url
    env["ACCESS_TOKEN"] = token
    env["OPERATOR_TOKEN"] = operator_token
    env["CLIENT_ID"] = client_id
    if vus is not None:
        env["PERF_VUS"] = str(vus)
        for stage, seconds in durations.items():
            env[f"PERF_{stage.upper()}_SECONDS"] = str(seconds)
    return env


def collect_level(scenario_name, vus, base_url, durations):
    token, client_id = fetch_token()
    env = build_k6_env(base_url, token, fetch_operator_token(), client_id, durations, vus=vus)
    timeout = sum(durations.values()) + 60
    sampler = DockerStatsSampler()
    started = datetime.now(timezone.utc)
    sampler.start()
    try:
        code, metrics = run_k6(env, timeout)
    finally:
        resources = sampler.stop()
    finished = datetime.now(timezone.utc)

    if code != 0:
        metrics = None
    plateau = plateau_report(metrics, durations["steady"])
    mod_metrics = module_metrics_report(metrics)
    journey = journey_percent(metrics)
    measured = (
        code == 0
        and journey is not None
        and plateau["error_percent"] is not None
        and None not in plateau["http_latency_ms"].values()
    )
    status = "failed" if code != 0 else ("complete" if measured else "partial")
    return {
        "scenario": scenario_name,
        "vus": vus,
        "status": status,
        "window_utc": {"started_at": started.isoformat(), "finished_at": finished.isoformat()},
        "k6": {
            "status": "measured" if measured else "incomplete",
            "exit_code": code,
            "plateau": plateau,
            "journey_completed_percent": journey,
        },
        "module_metrics": mod_metrics,
        "resources": resources,
    }


def save_report(path, report):
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    temporary.replace(path)


def format_num(value, fmt=".2f"):
    return "n/a" if value is None else format(value, fmt)


def print_summary(report):
    print("\nResumen de campaña k6:")
    header = (
        f"{'Escenario':<16} {'VUs':>5} {'Estado':<9} {'p95(ms)':>9} {'req/s':>8} "
        f"{'Err(%)':>7} {'QR OK(%)':>9} {'Notif OK(%)':>12} {'Reint(%)':>9}"
    )
    print(header)
    print("-" * len(header))
    for level in report["levels"]:
        p = level["k6"]["plateau"]
        m = level["module_metrics"]
        print(
            f"{level['scenario']:<16} {level['vus']:>5} {level['status']:<9} "
            f"{format_num(p['http_latency_ms']['p95']):>9} "
            f"{format_num(p['attempted_per_second']):>8} "
            f"{format_num(p['error_percent']):>7} "
            f"{format_num(m['qr_generation_success_rate_percent']):>9} "
            f"{format_num(m['notification_success_rate_percent']):>12} "
            f"{format_num(m['notification_retry_rate_percent']):>9}"
        )


def run_smoke(base_url):
    print(f"Smoke against {base_url} (1 VU, 1 iteration)...", flush=True)
    token, client_id = fetch_token()
    env = build_k6_env(base_url, token, fetch_operator_token(), client_id, DURATIONS, vus=None)
    code, metrics = run_k6(env, 45)
    if code != 0:
        print("Smoke failed. Check running M8 containers, Keycloak, and k6.", file=sys.stderr)
        return code if isinstance(code, int) and code > 0 else 1
    print("Smoke passed:", json.dumps(module_metrics_report(metrics)))
    return 0


def run_campaign(base_url, durations):
    started = datetime.now(timezone.utc)
    report = {
        "scenario": "mixed",
        "base_url": base_url,
        "status": "in_progress",
        "levels_vus": [vus for _, vus in SCENARIOS],
        "durations_seconds": durations,
        "window_utc": {"started_at": started.isoformat(), "finished_at": None},
        "levels": [],
    }
    try:
        directory = Path(tempfile.mkdtemp(prefix=f"k6-report-{started:%Y%m%dT%H%M%SZ}-", dir="."))
        path = directory / "report.json"
        save_report(path, report)
        print(f"Campaign report: {path}", flush=True)
        try:
            for scenario_name, vus in SCENARIOS:
                print(f"\n>>> Running {scenario_name} ({vus} VUs)...", flush=True)
                level = collect_level(scenario_name, vus, base_url, durations)
                report["levels"].append(level)
                level["delta_vs_50"] = compare(level, report["levels"][0])
                save_report(path, report)
                if level["status"] == "failed":
                    report["status"] = "failed"
                    break
            else:
                report["status"] = (
                    "complete" if all(row["status"] == "complete" for row in report["levels"]) else "partial"
                )
        except KeyboardInterrupt:
            report["status"] = "interrupted"
        except RuntimeError as exc:
            print(f"Campaign stopped: {exc}", file=sys.stderr)
            report["status"] = "failed"
        report["window_utc"]["finished_at"] = datetime.now(timezone.utc).isoformat()
        save_report(path, report)
    except OSError as exc:
        print(f"Could not save campaign report: {exc}", file=sys.stderr)
        return 1

    print_summary(report)
    print(f"\nCampaign {report['status']}: {path}")
    return {"complete": 0, "interrupted": 130}.get(report["status"], 1)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--smoke", action="store_true", help="Run 1 VU / 1 iteration against the running stack")
    args = parser.parse_args(argv)
    base_url = (os.environ.get("BASE_URL") or DEFAULT_BASE_URL).strip().rstrip("/")
    try:
        durations = resolve_durations()
        if args.smoke:
            return run_smoke(base_url)
        return run_campaign(base_url, durations)
    except ValueError as exc:
        parser.error(str(exc))
    except RuntimeError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
