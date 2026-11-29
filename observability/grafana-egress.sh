#!/bin/sh
set -eu
export LC_ALL=C

invalid() {
    printf 'Grafana egress: invalid %s\n' "$1" >&2
    exit 1
}

credentials=${1:-/run/m8/grafana-cloud.vars}
[ -f "$credentials" ] && [ -r "$credentials" ] || invalid 'credential file'
host= id= token= endpoint= protocol= headers=
seen=' '
otlp=0 legacy=0
unset OTEL_EXPORTER_OTLP_HEADERS GRAFANA_CLOUD_API_TOKEN GRAFANA_CLOUD_INSTANCE_ID
while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|\#*) continue ;; esac
    # Accept Grafana's copy/paste format without sourcing it or expanding values.
    line=${line#export }
    case "$line" in *=*) ;; *) invalid 'credential file' ;; esac
    key=${line%%=*}
    value=${line#*=}
    case "$value" in
        \"*\") value=${value#\"}; value=${value%\"} ;;
        \'*\') value=${value#\'}; value=${value%\'} ;;
    esac
    case "$key" in
        OTEL_SERVICE_NAME) ;; # The backend sets its own resource name.
        OTEL_EXPORTER_OTLP_ENDPOINT) endpoint=$value; otlp=1 ;;
        OTEL_EXPORTER_OTLP_PROTOCOL) protocol=$value; otlp=1 ;;
        OTEL_EXPORTER_OTLP_HEADERS) headers=$value; otlp=1 ;;
        GRAFANA_CLOUD_OTLP_HOST) host=$value; legacy=1 ;;
        GRAFANA_CLOUD_INSTANCE_ID) id=$value; legacy=1 ;;
        GRAFANA_CLOUD_API_TOKEN) token=$value; legacy=1 ;;
        *) invalid 'credential file' ;;
    esac
    case "$seen" in *" $key "*) invalid 'credential file' ;; esac
    seen="$seen$key "
done < "$credentials"

if [ "$otlp" = 1 ]; then
    [ "$legacy" = 0 ] || invalid 'credential file'
    [ "$protocol" = http/protobuf ] || invalid protocol
    endpoint=${endpoint%/}
    case "$endpoint" in
        https://*/otlp) host=${endpoint#https://}; host=${host%/otlp} ;;
        *) invalid endpoint ;;
    esac
fi

# Reject non-DNS characters (including newlines) before checking the pattern.
case "$host" in
    ''|*[!a-z0-9.-]*) invalid host ;;
esac
label=${host%%.*}
[ "${#label}" -le 63 ] || invalid host
printf '%s\n' "$host" | grep -Eq '^otlp-gateway-[a-z0-9]([a-z0-9-]*[a-z0-9])?\.grafana\.net$' || invalid host

if [ "$otlp" = 1 ]; then
    case "$headers" in
        'Authorization=Basic%20'*) basic=${headers#Authorization=Basic%20} ;;
        'Authorization=Basic '*) basic=${headers#Authorization=Basic } ;;
        *) invalid headers ;;
    esac
    # Only decode the characters of a Base64 credential. Never decode control characters.
    basic=$(printf '%s' "$basic" | sed 's/%2[Bb]/+/g; s/%2[Ff]/\//g; s/%3[Dd]/=/g')
    printf '%s\n' "$basic" | grep -Eq '^[A-Za-z0-9+/]+={0,2}$' || invalid headers
else
    case "$id" in
        ''|*[!0-9]*) invalid 'instance ID' ;;
        *[1-9]*) ;;
        *) invalid 'instance ID' ;;
    esac
    [ -n "$token" ] || invalid 'API token'
    basic=$(printf '%s:%s' "$id" "$token" | base64 -w 0)
fi

umask 077
config=$(mktemp /tmp/grafana-egress.XXXXXX)
export GRAFANA_CLOUD_OTLP_HOST="$host" GRAFANA_EGRESS_BASIC_AUTH="$basic"
envsubst '${GRAFANA_CLOUD_OTLP_HOST} ${GRAFANA_EGRESS_BASIC_AUTH}' \
    < /etc/m8/grafana-egress.conf.template > "$config"
unset GRAFANA_EGRESS_BASIC_AUTH
exec nginx -e stderr -c "$config"
