#!/usr/bin/env python3
"""Muestrea un proyecto Compose local y exporta únicamente métricas a OTLP/HTTP."""

import argparse
from http.client import HTTPException
import json
import math
from pathlib import Path
import re
import subprocess
import sys
import time
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

DOCKER_TIMEOUT = 10
OTLP_TIMEOUT = 3
COMPOSE_FILE = Path(__file__).resolve().parents[1] / 'docker-compose.yml'
STATES = {'created': 1, 'running': 2, 'paused': 3, 'restarting': 4,
          'exited': 5, 'dead': 6, 'removing': 7}
UNITS = {'B': 1, 'kB': 1000, 'MB': 1000**2, 'GB': 1000**3, 'TB': 1000**4,
         'PB': 1000**5, 'KiB': 1024, 'MiB': 1024**2, 'GiB': 1024**3,
         'TiB': 1024**4, 'PiB': 1024**5}
CONTAINER_ID = re.compile(r'[0-9a-f]{64}')


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


# No proxies ni redirecciones: la única salida es 127.0.0.1.
OPENER = build_opener(ProxyHandler({}), NoRedirect())


def json_rows(output):
    """Compose puede emitir un array JSON o un objeto por línea (Docker stats)."""
    if output.lstrip().startswith('['):
        rows = json.loads(output)
    else:
        rows = [json.loads(line) for line in output.splitlines() if line.strip()]
    if not all(isinstance(row, dict) for row in rows):
        raise ValueError('se esperaba un objeto JSON por contenedor')
    return rows


def project_containers(rows, project):
    return {
        row['ID']: row for row in rows
        if row.get('Project') == project
        and isinstance(row.get('ID'), str) and CONTAINER_ID.fullmatch(row['ID'])
        and all(isinstance(row.get(key), str) and row[key] for key in ('Name', 'Service'))
    }


def read_size(value):
    match = re.fullmatch(r'\s*([0-9]+(?:\.[0-9]+)?)\s*([A-Za-z]+)\s*', value)
    if match and match[2] in UNITS:
        size = float(match[1]) * UNITS[match[2]]
        if math.isfinite(size):
            return round(size)
    return None


def read_percent(value):
    match = re.fullmatch(r'([0-9]+(?:\.[0-9]+)?)%', value.strip())
    if match:
        percent = float(match[1])
        if math.isfinite(percent):
            return percent
    return None


def attributes(**values):
    return [{'key': key, 'value': {'stringValue': value}} for key, value in values.items()]


def otlp_payload(project, containers, stats, timestamp_ns):
    metrics = {}
    stats_by_id = {row.get('ID'): row for row in stats}

    def point(name, unit, labels, value):
        if value is None:
            return
        metric = metrics.setdefault(name, {
            'name': 'm8.docker.container.' + name, 'gauge': {'dataPoints': []},
        })
        if unit is not None:
            metric['unit'] = unit
        number = {'asDouble': value} if isinstance(value, float) else {'asInt': str(value)}
        metric['gauge']['dataPoints'].append({
            'attributes': labels, 'timeUnixNano': str(timestamp_ns), **number,
        })

    for container_id, row in containers.items():
        labels = attributes(compose_project=project, compose_service=row['Service'],
                            container_name=row['Name'])
        state = row.get('State')
        point('state', None, labels, STATES.get(state, 0))
        stat = stats_by_id.get(container_id)
        # Puede detenerse/reemplazarse entre ps y stats; no imputar muestras ausentes.
        if state != 'running' or not stat or stat.get('Name') != row['Name']:
            continue
        memory = stat.get('MemUsage', '').split('/')
        network = stat.get('NetIO', '').split('/')
        point('cpu.percent', '%', labels, read_percent(stat.get('CPUPerc', '')))
        if len(memory) == 2:
            point('memory.usage', 'By', labels, read_size(memory[0]))
            point('memory.limit', 'By', labels, read_size(memory[1]))
        if len(network) == 2:
            point('network.rx', 'By', labels, read_size(network[0]))
            point('network.tx', 'By', labels, read_size(network[1]))

    return {'resourceMetrics': [{
        'resource': {'attributes': [{'key': 'service.name', 'value': {'stringValue': 'm8-docker-stats'}}]},
        'scopeMetrics': [{'scope': {'name': 'm8.docker.stats'}, 'metrics': list(metrics.values())}],
    }]}


def docker(*args):
    return subprocess.run(
        ['docker', *args], capture_output=True, text=True, check=True, timeout=DOCKER_TIMEOUT,
    ).stdout


def collect(project, compose_file):
    rows = json_rows(docker('compose', '-f', str(compose_file), '--project-name', project,
                            'ps', '--all', '--no-trunc', '--format', 'json'))
    containers = project_containers(rows, project)
    running = [cid for cid, row in containers.items() if row.get('State') == 'running']
    stats = []
    if running:
        try:
            stats = json_rows(docker('stats', '--no-stream', '--no-trunc', '--format', 'json', *running))
        except (OSError, subprocess.SubprocessError, ValueError):
            print('docker stats no disponible; se publica solo el estado de Compose.', file=sys.stderr)
    return otlp_payload(project, containers, stats, time.time_ns())


def export(payload, port):
    if not payload['resourceMetrics'][0]['scopeMetrics'][0]['metrics']:
        return
    req = Request(f'http://127.0.0.1:{port}/v1/metrics', data=json.dumps(payload).encode(),
                  headers={'Content-Type': 'application/json'}, method='POST')
    try:
        with OPENER.open(req, timeout=OTLP_TIMEOUT):
            pass
    except (OSError, HTTPException, ValueError):
        print('OTLP local no disponible; se descarta la muestra (sin reintentos).', file=sys.stderr)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project-name', required=True, help='Nombre exacto del proyecto Compose de M8')
    parser.add_argument('--compose-file', default=COMPOSE_FILE, type=Path)
    parser.add_argument('--port', default=4318, type=int, help='Puerto OTLP/HTTP de 127.0.0.1')
    parser.add_argument('--interval', default=15, type=int, help='Pausa entre muestras, en segundos')
    parser.add_argument('--once', action='store_true')
    args = parser.parse_args()
    if not re.fullmatch(r'[a-z0-9][a-z0-9_-]*', args.project_name):
        parser.error('nombre de proyecto Compose inválido')
    if not 1 <= args.port <= 65535 or args.interval < 1:
        parser.error('puerto o intervalo fuera de rango')
    try:
        while True:
            try:
                export(collect(args.project_name, args.compose_file), args.port)
            except (OSError, subprocess.SubprocessError, ValueError):
                print('No se pudo leer el proyecto Compose local (docker compose ps).', file=sys.stderr)
                if args.once:
                    return 1
            if args.once:
                return 0
            time.sleep(args.interval)
    except KeyboardInterrupt:
        return 0


if __name__ == '__main__':
    sys.exit(main())
