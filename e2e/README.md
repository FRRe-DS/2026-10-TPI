# Team 10 — deployed M8 E2E checks

The repository backend runs with disposable PostgreSQL, Redis, RabbitMQ and Mailpit. No ports are published, no developer environment is loaded, and email stays inside the synthetic stack. Rabbit readiness requires the application and AMQP listener, not just an Erlang ping.

## Run and verify

From the repository root, with Docker, Compose and Node available, run this Bash block. Choose a unique project name; never reuse a shared stack. The verifier is also used by CI and accepts only one completed E2E container plus the complete two-case TAP result. **Compose exit zero alone is not success.**

```bash
node --test e2e/verify-run.test.mjs
(
  set -eu
  compose=(docker compose --project-name g10-m8-e2e-local --env-file e2e/compose.env -f e2e/docker-compose.yml)
  trap '"${compose[@]}" down --volumes --remove-orphans' EXIT
  status=0
  "${compose[@]}" up --build --abort-on-container-exit --exit-code-from e2e || status=$?
  printf '%s\n' "$status" > e2e-compose.status
  ids="$("${compose[@]}" ps --all --quiet e2e)"
  test "$(printf '%s\n' "$ids" | wc -w)" -eq 1
  docker inspect --format '{{json .State}}' "$ids" > e2e-state.json
  docker logs "$ids" > e2e-tap.log 2>&1
  node e2e/verify-run.mjs "$status" e2e-state.json e2e-tap.log
)
```

The state and raw TAP are captured **before** cleanup, including failures. Keep these files as evidence outside the commit; do not publish secrets or treat missing/Created/running containers as test passes. PowerShell capture must likewise preserve the Compose exit status, collect exactly one container's `.State` and `docker logs`, invoke the same verifier, and clean up in `finally`.

## Behavioral contract

- **QR:** authenticated via the isolated ephemeral RS256 dev token provider (`AUTH_DEV_TOKEN_PROVIDER_ENABLED=true` inside `internal: true`); issuing a new QR supersedes the previous one (`409` `/errores/qr-reemplazado`), first validation of the active QR returns `200` with `valido:true`, and replay with a distinct `Idempotency-Key` returns `409` with `/errores/qr-usado`.
- **Assignment:** two identical events require two ACKs, no retries/failures, one real correlated Mailpit email, and one `ENVIADA` tracking result with one `EXITO` attempt.

## Controlled regressions

After a genuine baseline pass, use separate disposable copies for QR reuse and duplicate SMTP mutations. Each must fail only its intended case with unchanged assertions. Preserve the duplicate email's assignment correlation and single tracking record. Clean up between runs, discard mutations, and rerun the byte-identical corrected original. These temporary mutations never belong in the PR.
