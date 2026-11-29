"""Offline checks of the Grafana HTTPS egress policy."""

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


OTLP = {
    'OTEL_SERVICE_NAME': 'm8-backend',
    'OTEL_EXPORTER_OTLP_ENDPOINT': 'https://otlp-gateway-fixture.grafana.net/otlp',
    'OTEL_EXPORTER_OTLP_PROTOCOL': 'http/protobuf',
    'OTEL_EXPORTER_OTLP_HEADERS': 'Authorization=Basic%20MTIzOmE%3D',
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
                cwd=ROOT, env={**CLOUD, **OTLP}, capture_output=True, text=True, timeout=5,
            )

    def test_grafana_exports_reach_nginx_with_literal_basic_auth(self):
        self.assert_startup_credentials(
            '\n'.join(f'export {key}="{value}"' for key, value in OTLP.items()),
        )

    def test_legacy_credentials_still_reach_nginx_with_basic_auth(self):
        self.assert_startup_credentials(
            '\n'.join(f'{key}={value}' for key, value in {**CLOUD, 'GRAFANA_CLOUD_API_TOKEN': 'a'}.items()),
        )

    def assert_startup_credentials(self, content):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            fixture = root / 'cloud.vars'
            fixture.write_text(content)
            source = (ROOT / 'observability/grafana-egress.sh').read_text()
            script = root / 'egress.sh'
            template = root / 'nginx.template'
            template.touch()
            script.write_text(source.replace('/etc/m8/grafana-egress.conf.template', str(template)))
            for name, body in {
                'envsubst': 'test "$GRAFANA_CLOUD_OTLP_HOST" = otlp-gateway-fixture.grafana.net &&\n'
                            'test "$GRAFANA_EGRESS_BASIC_AUTH" = MTIzOmE=\n',
                'nginx': 'test "$1" = -e && test "$3" = -c && test -f "$4" && rm -- "$4"\n',
            }.items():
                tool = root / name
                tool.write_text('#!/bin/sh\n' + body)
                tool.chmod(0o700)
            stale = dict.fromkeys(OTLP, 'must-not-be-read-from-environment')
            result = subprocess.run(
                ('sh', str(script), str(fixture)),
                env={**stale, 'PATH': f'{root}:{os.defpath}'},
                capture_output=True, text=True, timeout=5,
            )
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, '', ''))

    def test_otlp_inputs_fail_closed_without_printing_values(self):
        cases = (
            ('OTEL_EXPORTER_OTLP_ENDPOINT', 'https://not-grafana.invalid/otlp', 'host'),
            ('OTEL_EXPORTER_OTLP_ENDPOINT', 'https://otlp-gateway-fixture.grafana.net/other', 'endpoint'),
            ('OTEL_EXPORTER_OTLP_PROTOCOL', 'grpc', 'protocol'),
            ('OTEL_EXPORTER_OTLP_HEADERS', 'Authorization=Basic%20MTIzOmE=%0D%0A', 'headers'),
            ('OTEL_EXPORTER_OTLP_HEADERS', '', 'headers'),
        )
        for key, value, label in cases:
            with self.subTest(variable=key, case=label):
                content = '\n'.join(f'{name}={item}' for name, item in {**OTLP, key: value}.items())
                result = self.run_startup(content)
                self.assertEqual((result.returncode, result.stdout, result.stderr),
                                 (1, '', f'Grafana egress: invalid {label}\n'))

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
