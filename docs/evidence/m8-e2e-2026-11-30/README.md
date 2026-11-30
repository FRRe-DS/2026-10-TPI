# M8 E2E observed evidence, Team 10

Four full sanitized execution logs establish both passing behavior and independent regression detection for issue #26. These are passive copies of existing observations, not new executions or native review approval.

## Identity and results

- Tested implementation: `5fa31a11dde50a5c2896743571d9b391afc97ea2`, branch `codex/m8-e2e`.
- Tested tree: `3db282c91811db1eb9d6a7a77f3856a9e6acfc67`.
- This separate evidence-only commit is the commit introducing this directory. Its parent is the tested implementation; its own hash is discoverable with `git log --diff-filter=A --format=%H -- docs/evidence/m8-e2e-2026-11-30/README.md`. Execution evidence does not claim to test the later documentation commit.

| Existing observation, 2026-11-30 UTC | QR | Notification | Compose / guard / cleanup | Full output |
|---|---|---|---|---|
| Baseline, 04:03:31–04:04:23 | PASS | PASS | 0 / 0 / 0 | [baseline.txt](baseline.txt) |
| QR regression, 04:05:45–04:08:31 | Expected FAIL | PASS | 1 / 1 / 0 | [qr-regression.txt](qr-regression.txt) |
| Notification regression, 04:11:03–04:12:39 | PASS | Expected FAIL | 1 / 1 / 0 | [notification-regression.txt](notification-regression.txt) |
| Restored original, 04:14:41–04:15:35 | PASS | PASS | 0 / 0 / 0 | [restored.txt](restored.txt) |

Failure excerpts: `/qr/validaciones: unexpected HTTP status`, `200 !== 409`; `duplicate SMTP email for this recipient`, `2 !== 1`. The other scenario passes in each mutant. The guard ACCEPTs the original runs and REJECTs both mutants. Disposable mutations, genuine container/TAP state and cleanup are recorded in full output; they are not implementation changes.

## Provenance and privacy

Raw originals remain unmodified and ignored under `odd/tasks/`. Copies preserve meaningful output, commands, assertions, tested commit identity, timestamps, mutations and cleanup. Transformations remove ANSI/terminal controls, normalize UTF-8/LF and trailing whitespace, redact private absolute host paths, real email addresses, credentials, auth headers and sensitive environment values. Synthetic `.test`/`.invalid` addresses and opaque causal IDs are retained. Redaction markers are not actual credentials. Public image/dependency digests and isolated container IDs are not secrets.

The QR copy redacts the public real maintainer contact in upstream npm warnings at original lines 132 and 134–137. No raw supplemental inbox JSON is added. Embedded synthetic inbox evidence remains in the full log with address-like sender/Message-ID values redacted; the two distinct Mailpit IDs and trip/tracking correlation remain visible.

| Copy | Original under `odd/tasks/` | Original raw SHA-256 | Derived file SHA-256 |
|---|---|---|---|
| baseline.txt | e10-definitive-baseline-5fa31a1-20261130.log | `aaf24510e269e517382071ef369968eafee3479be5cb71e19bed5e14d76b69e6` | `76e5e8e64e742d7b99bca940aa1d24b50007b54ccd7762464f6b9894c231b1ff` |
| qr-regression.txt | e10-definitive-qr-5fa31a1-20261130.log | `fb4c1a0bb39cdec68d018537914598a51638ed6ef361ef34558090d876e9a6a5` | `a4730ee9770a288b8d36a81292ed60c54235991b423f603b79146f339d16185a` |
| notification-regression.txt | e10-definitive-email-5fa31a1-20261130.log | `ed25d676398c372161f5552dd738f00816cbabb3e81515bd0f8f94e3778f9650` | `6e92a2c32dfcdb9b82f4421c92f1f7f8e93511d131517d87328fc6c1ad7ef9a6` |
| restored.txt | e10-definitive-restored-5fa31a1-20261130.log | `674608a3bb570f1b8d7d299cee710bc01f461c4905bbdf1aae6a51be07a107ac` | `7ca3a91b111010f7770fd77b4c941b47369867633ddd877c4e849e486b6ff17e` |

Preparation readback checks all derived bytes against the bounded transformation, original hashes against the independent audit, outcome markers and privacy patterns. No real email, private host path, JWT, private key or terminal-control match remains. Pattern scanning is not native semantic review.

## Independent verification and review disposition

Existing independent functional verification: local `odd/tasks/independent-e10-20261130T042948Z.log` plus its runner/state capture; unchanged implementation rerun passed both scenarios and the shared guard, with 31/31 verifier tests and empty owned inventories after cleanup. Consolidated local E7 `odd/tasks/independent-eight-log-audit-20261130.log` independently verifies all eight E7/E10 logs: E10 manifest 18/18 hashes match, baseline/restored source map has **10**, not 11, equal entries. Original narrative is preserved in raw logs; this index and active tracking correct the count. These references are local provenance, not published supplements.

Native source review: **DECLINED**, not approved. The user selected **Omitir esta vez** for this exact source candidate. Parent validated `action=declined`, `consent=declined_this_candidate`, exact-target match (parent-supplied digest prefix `sha256:473131...`). No native approval receipt exists. RDD remains on and source risk remains high. This passive docs workunit does not reopen the skipped review or manufacture a PASS.

## Local delivery boundary

- Only four generated text copies plus this authored index belong to this commit. No source, tests, workflow, config or ignored tracking is included. Source and CI trees must remain identical to the tested parent.
- Applicable checks: full transformation/hash readback, outcome/privacy checks, staged whitespace and regular `100644` modes. Runtime harness: N/A for passive documentation; no extra Docker run.
- Rollback: remove only this directory, leaving implementation and ignored raw evidence intact.
- Preserve `exception-ok`, user-approved `size:exception 473` implementation authored lines plus this modest evidence index; generated logs excluded from authored count. Preserve feature → develop → main, with no merges. Cached-base reconciliation remains a later preflight concern, not completed here.
- Publication: **not performed**. CI run: **pending publication, no URL available**.
- Next: parent-led remote preflight within the separately authorized repository/session scope, then publication and independently observed CI. No fetch, push, GitHub read/write, PR, merge, review START or mode change in this preparation unit.
