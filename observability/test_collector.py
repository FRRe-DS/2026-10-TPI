import base64
import unittest

from collector import build_config


HOST = 'otlp-gateway-fixture.grafana.net'
BASIC = base64.b64encode(b'123:fixture').decode()
OTLP = {
    'OTEL_EXPORTER_OTLP_ENDPOINT': f'https://{HOST}/otlp/',
    'OTEL_EXPORTER_OTLP_PROTOCOL': 'http/protobuf',
    'OTEL_EXPORTER_OTLP_HEADERS': f'Authorization=Basic%20{BASIC.replace("=", "%3D")}',
}


class DirectCollectorTest(unittest.TestCase):
    def test_official_and_legacy_configuration_export_to_the_same_gateway(self):
        expected = {'exporters': {'otlp_http/grafana_cloud': {
            'endpoint': f'https://{HOST}/otlp',
            'headers': {'Authorization': f'Basic {BASIC}'},
        }}}
        self.assertEqual(build_config(OTLP), expected)
        self.assertEqual(build_config({
            **OTLP, 'OTEL_EXPORTER_OTLP_HEADERS': f'Authorization=Basic {BASIC}',
        }), expected)
        self.assertEqual(build_config({
            'GRAFANA_CLOUD_OTLP_HOST': HOST, 'GRAFANA_CLOUD_INSTANCE_ID': '123',
            'GRAFANA_CLOUD_API_TOKEN': 'fixture',
        }), expected)

    def test_invalid_configuration_is_rejected_without_echoing_values(self):
        cases = (
            ({'OTEL_EXPORTER_OTLP_ENDPOINT': 'https://fixture.invalid/otlp'}, 'HTTPS /otlp URL'),
            ({'OTEL_EXPORTER_OTLP_ENDPOINT': f'http://{HOST}/otlp'}, 'HTTPS /otlp URL'),
            ({'OTEL_EXPORTER_OTLP_PROTOCOL': 'grpc'}, 'must be http/protobuf'),
            ({'OTEL_EXPORTER_OTLP_HEADERS': f'Authorization=Basic%20{BASIC}%0D%0A'}, 'one Basic'),
            ({'OTEL_EXPORTER_OTLP_HEADERS': 'Authorization=Basic%20Zg=='}, 'invalid Grafana credentials'),
            ({'GRAFANA_CLOUD_API_TOKEN': 'fixture'}, 'Do not mix'),
        )
        for update, error in cases:
            with self.subTest(keys=tuple(update), error=error):
                with self.assertRaisesRegex(ValueError, error) as context:
                    build_config({**OTLP, **update})
                self.assertNotIn('fixture', str(context.exception))
                self.assertNotIn(BASIC, str(context.exception))
