# Security Policy — Smart Pickup «أمانة»

**Scope:** Slice 1 (online OTP flow) and Slice 2 (offline paper re-entry + backup/restore).
**Data:** synthetic only. No real personal data may be entered, logged, stored, or committed.

## 1. Assets and data classification

| Asset | Where | Sensitivity | Control |
|---|---|---|---|
| Pickups (`request_id`, `class_code`, `purpose`, `code_hmac`, `status`, `failed_attempts`, `created_at`, `expires_at`, `used_at`, `source`) | Private Google Sheet `Pickups` | Internal (synthetic demo) | Owner-only sheet access; web app executes as owner; raw OTP never stored |
| Audit trail | Private Google Sheet `Audit_Log` | Internal | Append-only by app; contains no OTP, token, email, IP, or name |
| Offline_Log (`handover_ref`, `date`, `class_code`, `purpose`) | Private Google Sheet `Offline_Log` | Internal | Owner paste area for paper rows; cleared after import |
| Script Properties (`SPREADSHEET_ID`, `GUARD_EMAILS`, `CLASS_CODES`, `OTP_HMAC_KEY`) | Apps Script project | `OTP_HMAC_KEY` and allowlist are configuration/secrets | Never committed; `.env.example` holds synthetic placeholders only |
| Public web app URL | Internet | Public by design | Anyone can open; every request validated server-side |
| Guard web app URL (`.../exec?page=guard` on the guard deployment) | Internet + Google sign-in | Restricted by platform sign-in + allowlist | Page and every guard function call re-check `assertGuard_()` server-side |

**Never stored / never logged:** child names or photos, guardian names/phones/emails, IP addresses, device identifiers, raw OTP values in Sheets/audit/logs, raw anonymous tokens, stack traces. Guard allowlist emails live only in Script Property `GUARD_EMAILS`; denial auditing uses `sha256(email)` only inside a bounded cache key and writes only role/action/target/result to the sheet.

## 2. Trust boundaries and controls

| Boundary | Threat | Control | Verified by |
|---|---|---|---|
| Internet → Apps Script | Malicious or oversized input | Server-side length/class/purpose validation; class must match server list; purpose must be `arrival`/`delegation` | Local mock tests |
| Internet → Google Sheets | OTP disclosure via Sheets | `Pickups.code_hmac` stores only HMAC-SHA256; raw OTP never written to Sheets; UI uses `textContent` only | Local mock tests |
| Internet → Apps Script | OTP guessing/brute force | 6-digit CSPRNG code, 5-minute expiry, 5 wrong attempts → lock, single-use atomic under `LockService`, per-token/class/global caps | Local mock tests |
| Internet → Apps Script | Code spam exhausting quota | Per-token 3 requests / 10 min; per-class 3 active pending codes; global daily cap 300 | Local mock tests |
| Internet → Guard page | Non-guard opens guard URL | Separate guard deployment requires Google sign-in; `doGet(?page=guard)` calls `assertGuard_()` before serving `Guard.html`; unauthorized get plain «غير مسموح» page | Local mock tests |
| Internet → Guard API | Non-guard calls `getGuardPickups` / `confirmPickup` directly | `assertGuard_()` is first statement in every guard function, before input validation/lookup; same generic `not_allowed` whether target exists or not | Local mock tests |
| Guard action | OTP timing attack | Constant-time `hmacEquals_` comparison | Code review |
| Guard action | Accidental double use / replay | `confirmPickup` consumes atomically under lock; already-used returns `already_used` | Local mock tests |
| Local machine / repository | Leaked secrets | No secrets in code; `.env.example` placeholders only; `.gitignore` excludes `.env*`, keys, local config | Repo grep |

## 3. Abuse limits and failure behavior

| Control | Value |
|---|---|
| OTP length | 6 digits |
| OTP expiry | 5 minutes (300 seconds) |
| Max wrong attempts per request | 5 (then locked) |
| Requests per anonymous token | 3 / 10 minutes |
| Active pending codes per class | 3 |
| Global codes per day (`Africa/Tunis`) | 300 |
| Denied-audit rows per day | 200 (plus dedupe cache per hashed-key/action/reason for 10 min) |
| Lock timeout | 10 seconds → returns `busy` |
| List pickups cap | 100 |

Errors are generic Arabic messages (`ERROR_MESSAGES_` in `Code.gs`); internal errors are logged server-side without tokens, codes, emails, or IPs.

## 4. Guard authorization (Slice 1)

- `assertGuard_()` is the **first statement** of `getGuardPickups()` and `confirmPickup()`, before validating or looking up any `requestId`/`code`; `doGet(?page=guard)` also calls it before serving `Guard.html`.
- Unauthorized calls return the same generic `not_allowed` error whether the target exists or not (no existence leak).
- Allowlist `GUARD_EMAILS` is split on commas/whitespace/semicolons, trimmed, lowercased, blank entries dropped. An empty active email is always refused. An empty allowlist denies everyone.
- Denied guard calls are audited with `actor_role=guard`, action (`guard` or `confirm`), target (`-` or validated UUID), result (`denied_not_allowlisted`, `denied_empty_allowlist`, `denied_no_email`). The audit row contains no raw email. Denial auditing is bounded by the same once-per-10-min cache and 200/day cap as participant denials.
- The guard deployment is a second Web app deployment of the same script with **Execute as: Me** and **Who has access: Anyone with a Google account**. That platform-level sign-in plus the server allowlist must be verified live.

## 5. Offline paper import (Slice 2)

- `importOfflineLog()` is owner-only (active email must equal effective email).
- Each paper row gets `request_id = "paper:<handover_ref>"`, so duplicates and re-runs are skipped (idempotent).
- Invalid rows (bad ref, date, class, or purpose) are skipped; `{imported, skipped}` returned.
- Audit rows written for each successful import with `actor_role=owner`, action `offline_import`.

## 6. Backup/restore

- `exportBackup()` owner-only returns JSON for all three sheets (no secrets, no raw OTPs).
- `restoreBackup(json)` owner-only validates shape, refuses non-empty sheets (`not_empty`), refuses malformed backups (`invalid_backup`), writes rows, appends audit `owner/restore/-/ok`.
- Intended flow: new clean spreadsheet → set `SPREADSHEET_ID` → `initialize` → `restoreBackup`.

## 7. Known limitations

- **Not verified live yet:** local mock tests only at this stage; Google deployment, real OTP timing, and guard Google sign-in are verified only when the owner runs the live smoke test in `RUNBOOK.md`.
- **Cache dependency for guard display:** the guard screen lists raw codes from `CacheService`; if Google evicts a cache entry early, that code disappears from the guard list before its 5-minute sheet expiry (the request still expires safely; the guardian can request a new code). Documented trade-off to keep raw OTPs out of persistent storage.
- **Delegated adult identity is not verified** beyond holding the one-time code; the guardian is responsible for sharing it with the right adult. No SMS/push is sent (no paid APIs).
- **Anonymous rate limiting** is per token + class + daily global cap; clearing browser storage yields a new token. No IPs or device IDs are collected.
- **OTP codes are 6 digits** (1,000,000 values) with 5-minute expiry, 5-attempt lock per request, and guard-only confirmation; designed for a gate workflow, not internet-scale authentication.
- **Free-tier quotas** for Apps Script/Sheets/CacheService are **UNVERIFIED** here; check official Google documentation before high-volume use.
- **Offline rows are entered manually** by the owner from paper forms; date is recorded, exact handover time is unknown (stored as date + 12:00Z placeholder).
- **No live gitleaks/trivy scan** has been run in this environment (tools not installed).

## 8. Reporting

This is a learning/demo project with synthetic data only. If you find a vulnerability, open a private report to the repository owner rather than posting real data or exploit details publicly. Never include real personal data in a report; use synthetic examples.