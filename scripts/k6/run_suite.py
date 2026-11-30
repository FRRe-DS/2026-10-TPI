"""Run the mixed k6 campaign against local M8."""

import argparse
from datetime import datetime, timezone
from ipaddress import ip_address
import json
import os
from pathlib import Path
import re
import sys
import tempfile

import run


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


def collect_level(vus, env):
    started = datetime.now(timezone.utc)
    code, metrics = run.run_k6("mixed", {**env, "PERF_VUS": str(vus)}, sum(run.DURATIONS.values()) + 30)
    finished = datetime.now(timezone.utc)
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


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.parse_args(argv)
    return run_campaign(app_environment(parser))


def run_campaign(env):
    started = datetime.now(timezone.utc)
    report = {
        "scenario": "mixed", "status": "in_progress", "levels_vus": LEVELS,
        "durations_seconds": run.DURATIONS, "window_utc": {"started_at": started.isoformat(), "finished_at": None},
        "levels": [],
    }
    try:
        directory = Path(tempfile.mkdtemp(prefix=f"k6-mixed-{started:%Y%m%dT%H%M%SZ}-", dir="."))
        path = directory / "report.json"
        save_report(path, report)
        print(f"Campaign report: {path}", flush=True)
        try:
            for vus in LEVELS:
                level = collect_level(vus, env)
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
