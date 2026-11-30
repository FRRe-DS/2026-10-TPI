"""Configure the Collector's direct OTLP/HTTP export to Grafana Cloud."""

import base64
import binascii
import json
import os
import re
import sys
from urllib.parse import unquote


HOST = r'otlp-gateway-[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.grafana\.net'
OTLP_KEYS = ('OTEL_EXPORTER_OTLP_ENDPOINT', 'OTEL_EXPORTER_OTLP_PROTOCOL',
             'OTEL_EXPORTER_OTLP_HEADERS')
LEGACY_KEYS = ('GRAFANA_CLOUD_OTLP_HOST', 'GRAFANA_CLOUD_INSTANCE_ID',
               'GRAFANA_CLOUD_API_TOKEN')


def build_config(env):
    if any(key in env for key in OTLP_KEYS):
        if any(key in env for key in LEGACY_KEYS):
            raise ValueError('Do not mix OTLP and legacy Grafana Cloud settings')
        endpoint, protocol, headers = (env.get(key, '') for key in OTLP_KEYS)
        if protocol != 'http/protobuf':
            raise ValueError('OTEL_EXPORTER_OTLP_PROTOCOL must be http/protobuf')
        match = re.fullmatch(rf'https://({HOST})/otlp/?', endpoint)
        if not match or len(match[1].split('.')[0]) > 63:
            raise ValueError('OTEL_EXPORTER_OTLP_ENDPOINT must be the Grafana Cloud HTTPS /otlp URL')
        host = match[1]
        auth = re.fullmatch(r'authorization=basic ([A-Za-z0-9+/]+={0,2})',
                            unquote(headers), re.ASCII | re.IGNORECASE)
        if not auth:
            raise ValueError('OTEL_EXPORTER_OTLP_HEADERS must contain one Basic Authorization header')
        basic = auth[1]
        try:
            user, sep, token = base64.b64decode(basic, validate=True).partition(b':')
            if not sep or not re.fullmatch(rb'[0-9]+', user) or not token:
                raise ValueError
        except (ValueError, binascii.Error):
            raise ValueError('OTEL_EXPORTER_OTLP_HEADERS contains invalid Grafana credentials') from None
    else:
        host, instance, token = (env.get(key, '') for key in LEGACY_KEYS)
        if not re.fullmatch(HOST, host) or len(host.split('.')[0]) > 63:
            raise ValueError('Set the Grafana Cloud OTLP variables in the Collector env file')
        if not re.fullmatch(r'[0-9]+', instance) or not token:
            raise ValueError('The legacy Grafana Cloud instance ID and token are required')
        basic = base64.b64encode(f'{instance}:{token}'.encode()).decode('ascii')

    return {'exporters': {'otlp_http/grafana_cloud': {
        'endpoint': f'https://{host}/otlp',
        'headers': {'Authorization': f'Basic {basic}'},
    }}}


def main():
    try:
        config = build_config(os.environ)
    except ValueError as error:
        sys.exit(str(error))

    # Use a config provider instead of writing credentials to disk or putting them in argv.
    binary = '/usr/local/bin/otelcol'
    os.execve(binary, [binary, '--config=file:/opt/m8/otel-collector.yml',
                      '--config=env:M8_CLOUD_EXPORT', *sys.argv[1:]],
              {'M8_CLOUD_EXPORT': json.dumps(config)})


if __name__ == '__main__':
    main()
