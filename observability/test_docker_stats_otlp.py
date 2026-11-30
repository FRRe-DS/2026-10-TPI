import io
import json
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

import docker_stats_otlp as sampler

RUNNING_ID = 'a' * 64
STOPPED_ID = 'b' * 64
OTHER_ID = 'c' * 64


def container(cid, name, state='running', project='m8-demo'):
    return {'ID': cid, 'Name': name, 'Project': project, 'Service': name, 'State': state,
            'Command': 'ignored-command', 'Labels': {'ignored': 'ignored-label'}}


class StatsTest(unittest.TestCase):
    def test_docker_json_formats_and_invalid_rows(self):
        self.assertEqual(sampler.json_rows('[{"Name":"api"}]'), [{'Name': 'api'}])
        self.assertEqual(sampler.json_rows('\n{"Name":"api"}\n{"Name":"db"}\n'),
                         [{'Name': 'api'}, {'Name': 'db'}])
        self.assertEqual(sampler.json_rows(''), [])
        with self.assertRaises(ValueError):
            sampler.json_rows('[null]')

    def test_mapping_and_allowlist(self):
        rows = [container(RUNNING_ID, 'api'), container(STOPPED_ID, 'db', 'exited'),
                container(OTHER_ID, 'other', project='other'), container('--all', 'invalid')]
        containers = sampler.project_containers(rows, 'm8-demo')
        metrics = sampler.otlp_payload('m8-demo', containers, [
            {'ID': RUNNING_ID, 'Name': 'api', 'CPUPerc': '128.5%',
             'MemUsage': '1.5MiB / 2GiB', 'NetIO': '3.2kB / 0B'},
            {'ID': OTHER_ID, 'Name': 'other', 'CPUPerc': '33.3%'},
            {'ID': STOPPED_ID, 'Name': 'db', 'CPUPerc': '0.0%'},
        ], 123)['resourceMetrics'][0]['scopeMetrics'][0]['metrics']
        mapped = {metric['name']: (metric.get('unit'), metric['gauge']['dataPoints']) for metric in metrics}
        prefix = 'm8.docker.container.'
        self.assertEqual([p['asInt'] for p in mapped[prefix + 'state'][1]], ['2', '5'])
        self.assertEqual([p['asDouble'] for p in mapped[prefix + 'cpu.percent'][1]], [128.5])
        self.assertEqual(mapped[prefix + 'memory.usage'][0], 'By')
        self.assertEqual(mapped[prefix + 'memory.usage'][1][0]['asInt'], '1572864')
        self.assertEqual(mapped[prefix + 'memory.limit'][1][0]['asInt'], '2147483648')
        self.assertEqual(mapped[prefix + 'network.rx'][1][0]['asInt'], '3200')
        point = mapped[prefix + 'network.tx'][1][0]
        self.assertEqual((point['asInt'], point['timeUnixNano']), ('0', '123'))
        self.assertEqual({a['key']: a['value']['stringValue'] for a in point['attributes']},
                         {'compose_project': 'm8-demo', 'compose_service': 'api', 'container_name': 'api'})
        for disallowed in (RUNNING_ID, STOPPED_ID, OTHER_ID, 'ignored-command', 'ignored-label'):
            self.assertNotIn(disallowed, json.dumps(metrics))

    def test_cpu_percentage_and_state_units_avoid_prometheus_ratio_suffix(self):
        containers = sampler.project_containers([container(RUNNING_ID, 'api')], 'm8-demo')
        payload = sampler.otlp_payload('m8-demo', containers, [
            {'ID': RUNNING_ID, 'Name': 'api', 'CPUPerc': '0.00%'},
        ], 123)
        metrics = {m['name']: m for m in payload['resourceMetrics'][0]['scopeMetrics'][0]['metrics']}
        with self.subTest(metric='cpu'):
            cpu = metrics['m8.docker.container.cpu.percent']
            self.assertEqual(cpu['unit'], '%')
            self.assertEqual(cpu['gauge']['dataPoints'][0]['asDouble'], 0.0)
        with self.subTest(metric='state'):
            self.assertNotIn('unit', metrics['m8.docker.container.state'])

    def test_unavailable_and_mismatched_samples(self):
        containers = sampler.project_containers([container(RUNNING_ID, 'api')], 'm8-demo')
        for stat in (None, {'ID': RUNNING_ID, 'Name': 'wrong', 'CPUPerc': '9%'},
                     {'ID': RUNNING_ID, 'Name': 'api', 'CPUPerc': '--',
                      'MemUsage': 'N/A / --', 'NetIO': '-- / --'}):
            with self.subTest(stat=stat):
                payload = sampler.otlp_payload('m8-demo', containers, [stat] if stat else [], 123)
                metrics = payload['resourceMetrics'][0]['scopeMetrics'][0]['metrics']
                self.assertEqual([m['name'] for m in metrics], ['m8.docker.container.state'])

    def test_stats_only_requested_project_and_state_survives_timeout(self):
        rows = [container(RUNNING_ID, 'api'), container(STOPPED_ID, 'db', 'exited'),
                container(OTHER_ID, 'other', project='other')]
        with patch.object(sampler, 'docker', side_effect=[json.dumps(rows),
                                                           subprocess.TimeoutExpired('docker', 10)]) as docker, \
             patch('sys.stderr', new_callable=io.StringIO):
            payload = sampler.collect('m8-demo', Path('m8.yml'))
            self.assertEqual(docker.call_args_list[0].args, ('compose', '-f', 'm8.yml', '--project-name',
                                                             'm8-demo', 'ps', '--all', '--no-trunc', '--format', 'json'))
            self.assertEqual(docker.call_args_list[1].args, ('stats', '--no-stream', '--no-trunc', '--format',
                                                             'json', RUNNING_ID))
            metrics = payload['resourceMetrics'][0]['scopeMetrics'][0]['metrics']
            self.assertEqual(len(metrics[0]['gauge']['dataPoints']), 2)

    def test_empty_project_never_invokes_global_stats_or_otlp(self):
        with patch.object(sampler, 'docker', return_value='') as docker, \
             patch.object(sampler.OPENER, 'open') as post:
            sampler.export(sampler.collect('m8-demo', Path('m8.yml')), 4318)
            docker.assert_called_once()
            post.assert_not_called()

    def test_export_loopback_and_tolerates_collector_down(self):
        containers = sampler.project_containers([container(RUNNING_ID, 'api')], 'm8-demo')
        payload = sampler.otlp_payload('m8-demo', containers, [], 123)
        with patch.object(sampler.OPENER, 'open', side_effect=ConnectionRefusedError) as post, \
             patch('sys.stderr', new_callable=io.StringIO) as stderr:
            sampler.export(payload, 4319)
            request = post.call_args.args[0]
            self.assertEqual(post.call_args.kwargs, {'timeout': sampler.OTLP_TIMEOUT})
            self.assertEqual(request.full_url, 'http://127.0.0.1:4319/v1/metrics')
            self.assertEqual(request.get_method(), 'POST')
            self.assertEqual(request.get_header('Content-type'), 'application/json')
            self.assertEqual(json.loads(request.data), payload)
            self.assertIn('OTLP local no disponible', stderr.getvalue())
