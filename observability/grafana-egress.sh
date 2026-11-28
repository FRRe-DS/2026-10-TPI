#!/bin/sh
set -eu
export LC_ALL=C

invalid() {
    printf 'Grafana egress: invalid %s\n' "$1" >&2
    exit 1
}

credentials=${1:-/run/m8/grafana-cloud.vars}
[ -f "$credentials" ] && [ -r "$credentials" ] || invalid 'credential file'
host= id= token=
seen=' '
while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
        ''|\#*) continue ;;
        GRAFANA_CLOUD_OTLP_HOST=*) key=host; host=${line#*=} ;;
        GRAFANA_CLOUD_INSTANCE_ID=*) key=id; id=${line#*=} ;;
        GRAFANA_CLOUD_API_TOKEN=*) key=token; token=${line#*=} ;;
        *) invalid 'credential file' ;;
    esac
    case "$seen" in *" $key "*) invalid 'credential file' ;; esac
    seen="$seen$key "
done < "$credentials"

export GRAFANA_CLOUD_OTLP_HOST="$host"
# Reject non-DNS characters (including newlines) before checking the pattern.
case "$host" in
    ''|*[!a-z0-9.-]*) invalid host ;;
esac
label=${host%%.*}
[ "${#label}" -le 63 ] || invalid host
printf '%s\n' "$host" | grep -Eq '^otlp-gateway-[a-z0-9]([a-z0-9-]*[a-z0-9])?\.grafana\.net$' || invalid host

case "$id" in
    ''|*[!0-9]*) invalid 'instance ID' ;;
    *[1-9]*) ;;
    *) invalid 'instance ID' ;;
esac
[ -n "$token" ] || invalid 'API token'

umask 077
config=$(mktemp /tmp/grafana-egress.XXXXXX)
GRAFANA_EGRESS_BASIC_AUTH=$(printf '%s:%s' "$id" "$token" | base64 -w 0)
export GRAFANA_EGRESS_BASIC_AUTH
unset token GRAFANA_CLOUD_API_TOKEN GRAFANA_CLOUD_INSTANCE_ID
envsubst '${GRAFANA_CLOUD_OTLP_HOST} ${GRAFANA_EGRESS_BASIC_AUTH}' \
    < /etc/m8/grafana-egress.conf.template > "$config"
unset GRAFANA_EGRESS_BASIC_AUTH
exec nginx -e stderr -c "$config"
