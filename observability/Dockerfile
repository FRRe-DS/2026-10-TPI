FROM docker.io/otel/opentelemetry-collector-contrib:0.148.0 AS upstream

FROM alpine:3.23
RUN apk add --no-cache ca-certificates python3
COPY --from=upstream /otelcol-contrib /usr/local/bin/otelcol
WORKDIR /opt/m8
COPY collector.py otel-collector.yml ./
USER 65534:65534
ENTRYPOINT ["python3", "-B", "collector.py"]
