"""Offline checks of the Compose boundary; never resolve the application's .env."""

import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
CLOUD = {
    'GRAFANA_CLOUD_OTLP_HOST': 'otlp-gateway-fixture.grafana.net',
    'GRAFANA_CLOUD_INSTANCE_ID': '123',
    'GRAFANA_CLOUD_API_TOKEN': 'fixture$LITERAL',
}
OBSERVABILITY = ('-f', 'observability/compose.yml')
STALE_CLOUD = dict(zip(CLOUD, ('otlp-gateway-stale.grafana.net', '456', 'stale-fixture')))
APP = ('-f', 'docker-compose.yml')
OVERLAY = ('-f', 'docker-compose.observability.yml')


class GrafanaCloudComposeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Keep only what is needed to find Docker and its Compose plugin.
        cls.cli_env = {key: os.environ[key] for key in ('PATH', 'HOME') if key in os.environ}
        try:
            result = cls.run_compose('version')
        except FileNotFoundError:
            raise unittest.SkipTest('Docker Compose is not installed')
        if result.returncode:
            raise unittest.SkipTest('Docker Compose is unavailable')

    @classmethod
    def run_compose(cls, *args, env=None):
        return subprocess.run(
            ('docker', 'compose', '--env-file', '/dev/null', *args),
            cwd=ROOT, env={**cls.cli_env, **(env or {})},
            capture_output=True, text=True, timeout=20,
        )

    def config_result(self, files, env=None, *, resolve=False):
        resolution = () if resolve else ('--no-env-resolution',)
        return self.run_compose(*files, 'config', *resolution, '--format', 'json', env=env)

    def config(self, files, env=None, *, resolve=False):
        result = self.config_result(files, env, resolve=resolve)
        # Don't include resolved environment or Compose output in failures.
        self.assertEqual(result.returncode, 0, 'Compose config should render')
        try:
            return json.loads(result.stdout)
        except ValueError:
            self.fail('Compose config did not emit valid JSON')

    def assert_observability_network(self, config):
        network = config['networks']['observability']
        self.assertEqual(network['name'], 'm8-observability')
        self.assertTrue(network['external'])

    def test_collector_publishes_both_otlp_protocols_on_loopback(self):
        config = self.config(OBSERVABILITY, {
            **STALE_CLOUD, 'M8_GRAFANA_ENV_FILE': '/dev/null',
            'M8_OBS_OTLP_GRPC_PORT': '14317', 'M8_OBS_OTLP_HTTP_PORT': '14318',
        })
        self.assert_observability_network(config)
        self.assertEqual(set(config['services']), {'collector'})
        service = config['services']['collector']
        self.assertEqual(Path(service['build']['context']), ROOT / 'observability')
        self.assertEqual(set(service['networks']), {'observability'})
        self.assertIn('m8-otel-collector', service['networks']['observability']['aliases'])
        self.assertTrue(service['init'])
        self.assertTrue(service['read_only'])
        self.assertEqual(service['restart'], 'unless-stopped')
        self.assertEqual({(p['host_ip'], str(p['published']), p['target'], p['protocol'])
                          for p in service['ports']}, {
            ('127.0.0.1', '14317', 4317, 'tcp'), ('127.0.0.1', '14318', 4318, 'tcp'),
        })
        self.assertFalse(service.get('volumes'), 'Collector must not mount the Docker socket or credentials')

    def test_collector_loads_grafana_exports_from_file(self):
        settings = {
            'OTEL_SERVICE_NAME': 'm8-backend',
            'OTEL_EXPORTER_OTLP_ENDPOINT': 'https://otlp-gateway-fixture.grafana.net/otlp',
            'OTEL_EXPORTER_OTLP_PROTOCOL': 'http/protobuf',
            'OTEL_EXPORTER_OTLP_HEADERS': 'Authorization=Basic%20MTIzOmE%3D',
        }
        with tempfile.NamedTemporaryFile(mode='w') as fixture:
            fixture.write(''.join(f'export {key}="{value}"\n' for key, value in settings.items()))
            fixture.flush()
            config = self.config(OBSERVABILITY, {
                **dict.fromkeys(settings, 'not-from-file'), 'M8_GRAFANA_ENV_FILE': fixture.name,
            }, resolve=True)
        self.assertTrue(config['services']['collector'].get('environment') == settings,
                        'Only the configured values in the synthetic file should reach the Collector')

    def test_default_file_and_build_context(self):
        config = self.config(OBSERVABILITY, STALE_CLOUD)
        source, = config['services']['collector']['env_file']
        self.assertEqual(Path(source['path']), ROOT / 'observability' / ('.env' + '.grafana'))
        self.assertTrue(source.get('required', True))
        self.assertEqual((ROOT / 'observability/.dockerignore').read_text().splitlines(),
                         ['**', '!Dockerfile', '!collector.py', '!otel-collector.yml'])

    def test_collector_keeps_legacy_http_port_and_default_grpc_port(self):
        config = self.config(OBSERVABILITY, {'M8_OTLP_HTTP_PORT': '24318'})
        self.assertEqual({p['target']: str(p['published']) for p in config['services']['collector']['ports']},
                         {4317: '4317', 4318: '24318'})

    def test_app_opt_in_only_connects_backend_without_cloud_credentials(self):
        base = self.config(APP)
        self.assertNotIn('observability', base['networks'])
        app = self.config(APP + OVERLAY)
        self.assert_observability_network(app)
        self.assertEqual(set(app['services']), set(base['services']))
        backend = app['services']['backend']
        original = base['services']['backend']
        self.assertEqual(set(backend['networks']), set(original['networks']) | {'observability'})
        self.assertEqual(backend.get('env_file'), original.get('env_file'))
        self.assertEqual(backend.get('depends_on'), original.get('depends_on'))
        expected = {
            'OTEL_SDK_DISABLED': 'false',
            'OTEL_EXPORTER_OTLP_ENDPOINT': 'http://m8-otel-collector:4318',
            'OTEL_EXPORTER_OTLP_PROTOCOL': 'http/protobuf',
            'OTEL_SERVICE_NAME': 'm8-backend',
        }
        self.assertTrue(backend['environment'] == {**original['environment'], **expected},
                        'Only local OTLP settings may be added to the backend environment')
        for name in base['services'].keys() - {'backend'}:
            self.assertTrue(app['services'][name] == base['services'][name],
                            f'The overlay must not change service {name}')

    def test_app_keeps_local_overrides_but_never_injects_cloud_env(self):
        app = self.config(APP + OVERLAY, {
            **STALE_CLOUD,
            'OTEL_SDK_DISABLED': 'true',
            'OTEL_EXPORTER_OTLP_ENDPOINT': 'http://collector-test:4318',
            'OTEL_EXPORTER_OTLP_PROTOCOL': 'grpc',
            'OTEL_EXPORTER_OTLP_HEADERS': 'Authorization=Basic%20fixture',
            'OTEL_SERVICE_NAME': 'm8-fixture',
        })
        env = app['services']['backend']['environment']
        self.assertEqual(env['OTEL_SDK_DISABLED'], 'true')
        self.assertEqual(env['OTEL_EXPORTER_OTLP_ENDPOINT'], 'http://collector-test:4318')
        self.assertEqual(env['OTEL_EXPORTER_OTLP_PROTOCOL'], 'http/protobuf')
        self.assertEqual(env['OTEL_SERVICE_NAME'], 'm8-fixture')
        for service in app['services'].values():
            runtime_env = service.get('environment', {})
            self.assertNotIn('OTEL_EXPORTER_OTLP_HEADERS', runtime_env)
            self.assertTrue(CLOUD.keys().isdisjoint(runtime_env),
                            'Cloud env must not be passed to app services')

    def test_all_three_pipelines_use_grafana_exporter(self):
        config = (ROOT / 'observability/otel-collector.yml').read_text()
        self.assertEqual([line.strip() for line in config.splitlines() if 'endpoint:' in line], [
            'endpoint: 0.0.0.0:4317', 'endpoint: 0.0.0.0:4318',
        ])
        self.assertEqual(config.count('exporters: [otlp_http/grafana_cloud]'), 3)
        self.assertIn('insecure: false', config)
