"""Offline checks of the Grafana HTTPS egress policy."""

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


class GrafanaEgressConfigTest(unittest.TestCase):
    def test_proxy_template_pins_routes_tls_and_redirect_policy(self):
        template = (ROOT / 'observability/grafana-egress.conf.template').read_text()
        host = '${GRAFANA_CLOUD_OTLP_HOST}'
        for signal in ('logs', 'metrics', 'traces'):
            path = f'/otlp/v1/{signal}'
            self.assertIn(f'location = {path} {{', template)
            self.assertIn(f'proxy_pass https://{host}{path};', template)
        self.assertEqual(template.count('proxy_pass '), 3)
        for directive in (
            'if ($request_method != POST) { return 405; }',
            'proxy_pass_request_headers off;', f'proxy_set_header Host {host};',
            'proxy_ssl_server_name on;', 'proxy_ssl_verify on;',
            'proxy_intercept_errors on;', 'proxy_hide_header Location;',
            'proxy_ignore_headers X-Accel-Redirect;',
            'error_page 301 302 303 307 308 =502 @redirect_rejected;',
        ):
            self.assertIn(directive, template)

    def run_startup(self, content):
        with tempfile.NamedTemporaryFile(mode='w') as fixture:
            fixture.write(content)
            fixture.flush()
            return subprocess.run(
                ('sh', str(ROOT / 'observability/grafana-egress.sh'), fixture.name),
                cwd=ROOT, env=CLOUD, capture_output=True, text=True, timeout=5,
            )

    def test_startup_requires_explicit_assignments_even_with_stale_environment(self):
        for key in CLOUD:
            for invalid in (key, f'{key}=duplicate\n{key}={CLOUD[key]}'):
                with self.subTest(variable=key, assignment=invalid != key):
                    content = '\n'.join(invalid if name == key else f'{name}={item}'
                                        for name, item in CLOUD.items())
                    result = self.run_startup(content)
                    self.assertEqual((result.returncode, result.stdout, result.stderr),
                                     (1, '', 'Grafana egress: invalid credential file\n'))

    def test_startup_rejects_invalid_values_without_echoing_input(self):
        cases = (
            ('GRAFANA_CLOUD_OTLP_HOST', 'fixture.example.invalid', 'host'),
            ('GRAFANA_CLOUD_OTLP_HOST', f'otlp-gateway-{"a" * 51}.grafana.net', 'host'),
            ('GRAFANA_CLOUD_OTLP_HOST', '', 'host'),
            ('GRAFANA_CLOUD_INSTANCE_ID', '0', 'instance ID'),
            ('GRAFANA_CLOUD_INSTANCE_ID', '-123', 'instance ID'),
            ('GRAFANA_CLOUD_API_TOKEN', '', 'API token'),
        )
        for key, value, label in cases:
            with self.subTest(variable=key, case=label):
                content = '\n'.join(f'{name}={item}' for name, item in {**CLOUD, key: value}.items())
                result = self.run_startup(content)
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse(result.stdout)
                self.assertTrue(result.stderr == f'Grafana egress: invalid {label}\n',
                                'Startup must reject invalid values with a static error')
