"""Offline checks of the Compose boundary; never resolve the application's .env."""

import json
import os
from pathlib import Path
import subprocess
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
        self.assertEqual(set(config['services']), {'collector', 'grafana-egress'})
        service = config['services']['collector']
        self.assertEqual(service['image'], 'docker.io/otel/opentelemetry-collector-contrib:0.148.0')
        self.assertEqual(set(service['networks']), {'observability', 'grafana_ingest'})
        self.assertTrue(config['networks']['grafana_ingest']['internal'])
        self.assertEqual(config['networks']['grafana_ingest']['driver'], 'bridge')
        self.assertIn('m8-otel-collector', service['networks']['observability']['aliases'])
        self.assertTrue(service['init'])
        self.assertEqual(service['restart'], 'unless-stopped')
        self.assertTrue(config['services']['grafana-egress']['init'])
        self.assertEqual(config['services']['grafana-egress']['restart'], 'unless-stopped')
        self.assertEqual({(p['host_ip'], str(p['published']), p['target'], p['protocol'])
                          for p in service['ports']}, {
            ('127.0.0.1', '14317', 4317, 'tcp'), ('127.0.0.1', '14318', 4318, 'tcp'),
        })
        self.assertEqual(len(service['volumes']), 1, 'Only the Collector config may be mounted')
        mount = service['volumes'][0]
        self.assertEqual(Path(mount['source']), ROOT / 'observability/otel-collector.yml')
        self.assertEqual(mount['target'], '/etc/otelcol-contrib/config.yaml')
        self.assertTrue(mount['read_only'])
        self.assertFalse(service.get('env_file'))
        self.assertFalse(service.get('environment'), 'Collector must have no credential input')

    def test_egress_isolated_and_reads_only_a_read_only_mount(self):
        config = self.config(OBSERVABILITY, {**STALE_CLOUD, 'M8_GRAFANA_ENV_FILE': '/dev/null'})
        proxy = config['services']['grafana-egress']
        self.assertEqual(proxy['image'], 'docker.io/library/nginx:1.30.0-alpine')
        self.assertEqual(set(proxy['networks']), {'grafana_ingest', 'grafana_outbound'})
        self.assertEqual(config['networks']['grafana_outbound']['driver'], 'bridge')
        self.assertFalse(config['networks']['grafana_outbound'].get('internal', False))
        self.assertFalse(proxy.get('ports'))
        self.assertFalse(proxy.get('environment'))
        self.assertFalse(proxy.get('env_file'))
        self.assertEqual(proxy['entrypoint'], ['/bin/sh', '/etc/m8/grafana-egress.sh'])
        self.assertEqual(proxy['user'], '101:101')
        self.assertTrue(any(mount.startswith('/tmp:') for mount in proxy['tmpfs']))
        self.assertTrue(proxy['read_only'])
        self.assertEqual(proxy['cap_drop'], ['ALL'])
        self.assertEqual(proxy['security_opt'], ['no-new-privileges:true'])
        mounts = {Path(m['source']): m for m in proxy['volumes']}
        self.assertEqual(set(mounts), {Path('/dev/null'), ROOT / 'observability/grafana-egress.sh',
                                      ROOT / 'observability/grafana-egress.conf.template'})
        secret = mounts[Path('/dev/null')]
        self.assertEqual(secret['target'], '/run/m8/grafana-cloud.vars')
        self.assertTrue(secret['read_only'])
        self.assertFalse(secret['bind']['create_host_path'])
        for name in ('grafana-egress.sh', 'grafana-egress.conf.template'):
            mount = mounts[ROOT / 'observability' / name]
            self.assertEqual(mount['target'], f'/etc/m8/{name}')
            self.assertTrue(mount['read_only'])

    def test_egress_does_not_inherit_cloud_environment_at_resolution(self):
        config = self.config(OBSERVABILITY, {
            **STALE_CLOUD, 'M8_GRAFANA_ENV_FILE': '/dev/null',
        }, resolve=True)
        for service in config['services'].values():
            self.assertFalse(service.get('environment'))
            self.assertFalse(service.get('env_file'))

    def test_egress_defaults_to_an_unversioned_compose_local_file(self):
        config = self.config(OBSERVABILITY, STALE_CLOUD)
        cloud_mount, = [mount for mount in config['services']['grafana-egress']['volumes']
                        if mount['target'] == '/run/m8/grafana-cloud.vars']
        self.assertEqual(Path(cloud_mount['source']), ROOT / 'observability/.env.grafana')
        self.assertTrue(cloud_mount['read_only'])
        self.assertFalse(cloud_mount['bind']['create_host_path'])
        ignore = subprocess.run(('git', 'check-ignore', '--quiet', '--', 'observability/.env.grafana'),
                                cwd=ROOT, capture_output=True, timeout=5)
        self.assertEqual(ignore.returncode, 0, 'The default credential path must be ignored by Git')
        self.assertIn('observability/.env.grafana', (ROOT / '.dockerignore').read_text().splitlines())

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

    def test_collector_targets_only_internal_proxy_for_all_three_signals(self):
        config = (ROOT / 'observability/otel-collector.yml').read_text()
        self.assertEqual([line.strip() for line in config.splitlines() if 'endpoint:' in line], [
            'endpoint: 0.0.0.0:4317', 'endpoint: 0.0.0.0:4318',
            'endpoint: http://grafana-egress:8080/otlp',
        ])
        self.assertEqual(config.count('exporters: [otlphttp/grafana_cloud]'), 3)
        self.assertNotRegex(config, 'GRAFANA_CLOUD_|basicauth|authenticator:')
