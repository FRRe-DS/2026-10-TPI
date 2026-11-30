"""Run the mixed k6 campaign against local M8 or a disposable loopback simulator."""

import argparse
from datetime import datetime, timezone
from ipaddress import ip_address
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

import keycloak
import run
from simulated_api import measure_simulation


LEVELS = (50, 100, 500, 1000)
ORIGIN = re.compile(r"(https?)://(localhost|\[[0-9a-f:]+\]|[0-9]+(?:\.[0-9]+){3})(?::([0-9]{1,5}))?/?",
                    re.ASCII | re.IGNORECASE)


def loopback_origin(raw):
    match = ORIGIN.fullmatch(raw)
    if not match:
        return None
    scheme, host, port = match.groups()
    # Use a literal even for localhost; do not rely on DNS or the hosts file.
    address = ip_address("127.0.0.1" if host.lower() == "localhost" else host.strip("[]"))
    if not address.is_loopback or (port is not None and not 0 < int(port) <= 65535):
        return None
    host = f"[{address}]" if address.version == 6 else str(address)
    return f"{scheme.lower()}://{host}" + (f":{int(port)}" if port is not None else "")


def timing_environment():
    return {f"PERF_{stage.upper()}_SECONDS": str(seconds) for stage, seconds in run.DURATIONS.items()}


def app_environment(parser):
    try:
        origin = loopback_origin(os.environ.get("BASE_URL", ""))
    except ValueError:
        origin = None
    if origin is None:
        parser.error("BASE_URL must be an explicit loopback HTTP(S) origin (e.g. http://127.0.0.1:3000)")
    # Never forward proxy settings, Grafana credentials, or inherited k6/load overrides.
    env = {key: os.environ[key] for key in ("PATH",) if key in os.environ}
    env["BASE_URL"] = origin
    keys = ("CLIENT_ID", *run.MIXED_TOKENS)
    if "K6_CLIENT_POOL" in os.environ:
        raw = os.environ["K6_CLIENT_POOL"]
        if len(raw.encode("utf-8")) > 64 * 1024:
            parser.error("K6_CLIENT_POOL must be at most 64 KiB")
        try:
            pool = json.loads(raw)
        except ValueError:
            pool = None
        if not isinstance(pool, list) or not pool or any(
            not isinstance(client, dict) or any(
                not isinstance(client.get(key), str) or not client[key].strip()
                for key in ("clientId", "token")
            ) for client in pool
        ):
            parser.error("K6_CLIENT_POOL must be a nonempty JSON array of clientId/token pairs")
        env["K6_CLIENT_POOL"] = raw
        keys = ("K6_SERVICE_TOKEN", "K6_NOTIFICATION_TOKEN")
    for key in keys:
        value = os.environ.get(key, "").strip()
        if not value:
            parser.error(f"{key} must be set and nonblank")
        env[key] = value
    env.update(timing_environment())
    return env


def save_report(path, report):
    # Replace a whole snapshot, so a stopped write does not truncate the previous one.
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    temporary.replace(path)


def journey_percent(metrics):
    series = metrics.get("journey_completed") if isinstance(metrics, dict) else None
    value = series.get("value") if isinstance(series, dict) else None
    return 100 * value if type(value) in (int, float) and 0 <= value <= 1 else None


def collect_level(vus, env, *, simulate=False):
    def execute(credentials):
        return run.run_k6("mixed", {**env, **credentials, "PERF_VUS": str(vus)}, sum(run.DURATIONS.values()) + 30)

    started = datetime.now(timezone.utc)
    if simulate:
        (code, metrics), evidence = measure_simulation(vus, execute)
    else:
        code, metrics = execute({})
    finished = datetime.now(timezone.utc)
    if not simulate:
        protected = tuple(env[key] for key in run.MIXED_TOKENS if key in env) + tuple(
            client["token"].strip() for client in json.loads(env.get("K6_CLIENT_POOL", "[]")))
        evidence = (run.telemetry("mixed", os.environ, int(started.timestamp()), int(finished.timestamp()),
                                  additional_protected=protected)
                    if code == 0 else {"status": "not_collected"})
    if code != 0:
        metrics = None
    plateau = run.plateau_report(metrics, run.DURATIONS["steady"])
    journey = journey_percent(metrics)
    measured = (journey is not None and plateau["error_percent"] is not None
                and None not in plateau["http_latency_ms"].values())
    status = ("failed" if code != 0 else
              "complete" if measured and evidence["status"] == "observed" else "partial")
    return {
        "vus": vus, "status": status,
        "window_utc": {"started_at": started.isoformat(), "finished_at": finished.isoformat()},
        "k6": {"status": "measured" if measured else "incomplete", "exit_code": code, "plateau": plateau,
               "journey_completed_percent": journey},
        "telemetry": evidence,
    }


def compare(plateau, baseline):
    def delta(value, base):
        return value - base if value is not None and base is not None else None

    return {
        "p95_ms": delta(plateau["http_latency_ms"]["p95"], baseline["http_latency_ms"]["p95"]),
        "successful_per_second": delta(plateau["successful_per_second"], baseline["successful_per_second"]),
        "http_error_percentage_points": delta(plateau["error_percent"], baseline["error_percent"]),
    }


def run_local_smoke():
    print("Local smoke only (simulated API; no M8 performance report).", flush=True)
    env = {key: os.environ[key] for key in ("PATH",) if key in os.environ}
    try:
        return subprocess.run(
            [sys.executable, "-B", str(Path(__file__).with_name("smoke_local.py").resolve())],
            env=env, timeout=20,
        ).returncode
    except (OSError, subprocess.TimeoutExpired):
        print("Could not complete the simulated smoke test.", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 130


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--simulate", action="store_true", help="Run all four levels against a disposable simulated API (default without M8 identity variables)")
    modes.add_argument("--smoke", action="store_true", help="Run one simulated journey without a campaign report")
    modes.add_argument("--keycloak", action="store_true", help="Provision local Keycloak identities, verify one M8 journey, then run all four levels")
    modes.add_argument("--keycloak-smoke", action="store_true", help="Provision local Keycloak identities and verify one M8 journey without load")
    args = parser.parse_args(argv)
    if args.keycloak or args.keycloak_smoke:
        secret = os.environ.get("K6_KEYCLOAK_ADMIN_SECRET", "").strip()
        if not secret:
            parser.error("K6_KEYCLOAK_ADMIN_SECRET must be set for the local Keycloak modes")
        return run_with_keycloak(secret, smoke_only=args.keycloak_smoke)
    if args.smoke:
        return run_local_smoke()
    identity_keys = ("CLIENT_ID", "K6_CLIENT_POOL", *run.MIXED_TOKENS)
    simulate = args.simulate or not any(key in os.environ for key in identity_keys)
    if simulate:
        env = {"PATH": os.environ["PATH"]} if "PATH" in os.environ else {}
        env.update(timing_environment())
        print("Local simulation (no M8, Grafana, Docker or email).", flush=True)
    else:
        env = app_environment(parser)
    return run_campaign(env, simulate=simulate)


def run_with_keycloak(secret, *, smoke_only):
    env = {key: os.environ[key] for key in ("PATH",) if key in os.environ}
    env["BASE_URL"] = "http://127.0.0.1:3000"
    try:
        with keycloak.identities(secret) as credentials:
            env.update(credentials)
            print("Local M8 smoke with Keycloak identities (1 VU, 1 iteration).", flush=True)
            code, _ = run.run_k6("mixed", env, 45)
            if code != 0:
                print("M8 smoke failed; no load started. Check M8, Mailpit and k6.", file=sys.stderr)
                return code or 1
            if smoke_only:
                print("M8 smoke passed.")
                return 0
            return run_campaign({**env, **timing_environment()}, simulate=False)
    except keycloak.KeycloakError as exc:
        print(f"Local Keycloak setup failed: {exc}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 130


def run_campaign(env, *, simulate):
    started = datetime.now(timezone.utc)
    report = {
        "scenario": "mixed", "status": "in_progress", "levels_vus": LEVELS,
        "durations_seconds": run.DURATIONS, "window_utc": {"started_at": started.isoformat(), "finished_at": None},
        "levels": [],
    }
    if simulate:
        report["mode"] = "simulation"
    prefix = "k6-mixed-simulated" if simulate else "k6-mixed"
    try:
        directory = Path(tempfile.mkdtemp(prefix=f"{prefix}-{started:%Y%m%dT%H%M%SZ}-", dir="."))
        path = directory / "report.json"
        save_report(path, report)
        print(f"Campaign report: {path}", flush=True)
        try:
            for vus in LEVELS:
                level = collect_level(vus, env, simulate=simulate)
                report["levels"].append(level)
                level["delta_vs_50"] = compare(level["k6"]["plateau"], report["levels"][0]["k6"]["plateau"])
                if level["status"] == "failed":
                    report["status"] = "failed"
                    break
                if vus != LEVELS[-1]:
                    save_report(path, report)
            else:
                report["status"] = ("complete" if all(row["status"] == "complete" for row in report["levels"])
                                    else "partial")
        except KeyboardInterrupt:
            report["status"] = "interrupted"
        report["window_utc"]["finished_at"] = datetime.now(timezone.utc).isoformat()
        save_report(path, report)
    except OSError:
        print("Could not run the campaign or save its report. Check writable storage and k6.", file=sys.stderr)
        return 1
    if report["status"] == "failed":
        print("k6 failed to finish normally (check the executable, timeout or k6 output).", file=sys.stderr)
    print(f"Campaign {report['status']}: {path}")
    return {"complete": 0, "interrupted": 130}.get(report["status"], 1)


if __name__ == "__main__":
    raise SystemExit(main())
