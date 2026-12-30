# Smart Pickup «أمانة» — Step 2: Design

Status: designed for build (Slice 1: online OTP flow + guard page; Slice 2: offline paper re-entry + backup/restore + docs).
Synthetic data only · no PII · free tools only.

## 1. Stack (free)

| Piece | Choice | Why |
|---|---|---|
| Guardian web app | Google Apps Script web app, deployed **Anyone** (execute as owner) | One link, no account, works on any phone, Arabic RTL |
| Guard web app | **Same script**, second deployment: **Anyone with Google account** + server allowlist `GUARD_EMAILS` | Google verifies the guard; server enforces least privilege |
| Storage | Private Google Sheet: `Pickups`, `Audit_Log`, `Offline_Log` | Free, same toolset as Youth Voice, easy backup |
| OTP store | `Pickups.code_hmac` + short-lived `CacheService` raw code for guard display | Persistent storage never holds the raw OTP |
| Offline fallback | Printed form (`docs/offline-paper-form.md`) + owner-only `importOfflineLog` | Works with no electricity/internet; records entered later idempotently |

## 2. Roles and permissions

| Role | May do | May NOT do |
|---|---|---|
| Guardian (anonymous) | `getToken`, `getClasses`, `requestCode(class, purpose, token)` | Open guard page, list codes, confirm handover, import, backup/restore |
| Guard (Google account in allowlist) | `getGuardPickups`, `confirmPickup(requestId, code)` | See guardian token / purpose / HMAC / names, issue codes, import, backup/restore |
| Owner (script owner = effective user) | `initialize`, `importOfflineLog`, `exportBackup`, `restoreBackup`, Script Properties | Read raw OTP from Sheets (only HMAC exists) |

**Authorization-first rule:** `assertGuard_()` is the first statement of `getGuardPickups`, `confirmPickup` and the `?page=guard` route — before validating `requestId`/`code`. Unauthorized callers get the same generic `not_allowed` whether the target exists or not. `GUARD_EMAILS` is trimmed/lowercased, blank entries dropped; empty email or empty allowlist denies everyone. Denial audit uses `sha256(email)` only as a bounded cache key; the raw email is never written.

## 3. Architecture (trust boundaries)

```mermaid
flowchart TB
    subgraph TB1["① Internet — untrusted"]
        direction LR
        U1["Guardian / delegated adult<br/>phone · no account"]
        U2["Guard<br/>Google account · gate device/browser"]
    end

    subgraph TB2["② Google Apps Script — server side · executes as owner"]
        direction LR
        S1["Public web app<br/>Anyone<br/>classes · request code<br/>rate limits · HMAC-only storage"]
        S2["Guard web app<br/>Anyone with Google account<br/>allowlist gate · list code+class<br/>confirm once"]
        S3["Owner functions<br/>initialize · offline import<br/>backup · restore"]
    end

    subgraph TB3["③ Google Sheets — private · owner only · 2FA"]
        direction LR
        D1[("Pickups<br/>code_hmac · status · attempts")]
        D2[("Audit_Log<br/>role · action · target · result")]
        D3[("Offline_Log<br/>paper rows to import")]
    end

    U1 -->|"HTTPS · no account"| S1
    U2 -->|"HTTPS · Google sign-in"| S2
    S1 -->|"validate · rate limit<br/>append pending + audit"| TB3
    S2 -->|"allowlist first<br/>read active · consume atomically"| TB3
    S3 -->|"owner only · import / backup / restore"| TB3
```

### 3.1 Trust boundaries

| # | Boundary | Inside | Rule |
|---|---|---|---|
| ① | Internet — untrusted | Guardian phone, guard browser | Nothing trusted; all input validated on server; generic Arabic errors |
| ② | Apps Script — server side | Public app, Guard app, owner functions | Only layer touching Sheets; guard/owner checks run first |
| ③ | Google Sheets — private | Pickups, Audit_Log, Offline_Log | Owner-only + 2FA; raw OTPs never stored |

### 3.2 Sequence (request → guard confirm)

```mermaid
sequenceDiagram
    autonumber
    actor P as Guardian / delegated adult
    participant PUB as Public web app
    participant C as CacheService (≤300s)
    participant DB as Google Sheets (private)
    actor G as Guard
    participant ADM as Guard web app

    P->>PUB: requestCode(class, purpose, token)
    PUB->>PUB: validate · per-token limit · lock · daily cap · class pending cap
    PUB->>PUB: random 6-digit OTP · HMAC(requestId|class|code)
    PUB->>DB: append pending row (code_hmac only) + audit
    PUB->>C: put raw code (TTL 300s) for guard list
    PUB-->>P: code + class + expiresAt (shown once)
    G->>ADM: Google sign-in
    ADM->>ADM: assertGuard_() first
    ADM->>DB: read pending + unexpired + attempts < 5
    ADM->>C: fetch raw codes for display
    ADM-->>G: cards: code + class + countdown only
    G->>ADM: confirmPickup(requestId, code)
    ADM->>ADM: assertGuard_() · lock · check expiry/attempts · HMAC compare
    ADM->>DB: status=used + used_at + audit
    ADM->>C: remove raw code
    ADM-->>G: used ✓ (second try → already_used)
```

## 4. Data model (Sheets)

**Pickups**
| Field | Type | Rule |
|---|---|---|
| `request_id` | UUID (lowercase) or `paper:<handover_ref>` | server-generated |
| `class_code` | from server class list (`CLASS_CODES` property or default synthetic list) | validated before use |
| `purpose` | `arrival` / `delegation` | not returned to the guard |
| `code_hmac` | 64-hex HMAC-SHA256(`request_id\|class_code\|code`, `OTP_HMAC_KEY`) | raw OTP never stored; key auto-generated (64 hex) in Script Properties if absent |
| `status` | `pending` / `used` | consumed atomically under `LockService` |
| `failed_attempts` | integer 0–5 | wrong codes increment; at 5 the request is locked |
| `created_at`, `expires_at`, `used_at` | UTC ISO strings (plain text) | expiry = created + 300 s |
| `source` | `live` / `paper` | offline rows use `paper` |

**Audit_Log**
`utc_time` · `actor_role` (`guardian` / `guard` / `owner`) · `action` (`request_code`, `confirm`, `guard`, `offline_import`, `restore`) · `target` (request id / `-`) · `result` (`ok`, `wrong_code`, `locked`, short denial codes).
No raw OTPs, tokens, emails, IPs, device IDs, or stack traces. Denied attempts are bounded: once per hashed token-or-email/action/reason per 10 min + 200/day cap.

**Offline_Log** (owner paste area)
`handover_ref` · `date` (`YYYY-MM-DD`) · `class_code` · `purpose` (`arrival` / `delegation`).

## 5. Key flows

1. **Token:** `getToken()` returns a random UUID; browser stores it in `localStorage` (`sp_token_v1`). Only `sha256(token)` is used in cache keys; never written to Sheets/audit.
2. **Classes:** `getClasses()` returns class codes from Script Property `CLASS_CODES` (comma-separated, e.g. `1A,1B,2A`, validated `[A-Z0-9]{1,4}`), falling back to synthetic defaults `1A,1B,2A,2B,3A,3B`.
3. **Request code:** `requestCode(classCode, purpose, token)` → validate token/class/purpose → per-token limit (3 / 10 min) → lock → daily global cap (300) → per-class active pending cap (3) → generate OTP → append pending row (HMAC) → cache raw code 300 s → audit `guardian/request_code/<id>/ok` → return raw code once.
4. **Guard list:** `getGuardPickups()` → `assertGuard_()` first → return pending, unexpired, `failed_attempts < 5` rows whose raw code is still cached → items only `{requestId, code, classCode, expiresAt}`, oldest first.
5. **Confirm:** `confirmPickup(requestId, code)` → `assertGuard_()` first → validate UUID + 6 digits → lock → row missing → `not_found`; `used` → `already_used`; attempts ≥ 5 → `locked`; past `expires_at` → `expired`; HMAC mismatch → increment `failed_attempts` (audit `wrong_code`, or `locked` at 5) → match → `status=used`, `used_at`, remove cache raw code, audit `guard/confirm/<id>/ok`.
6. **Offline import:** `importOfflineLog()` owner-only → validate each `Offline_Log` row → skip invalid/duplicate `paper:<ref>` → append `used`/`paper` pickup + audit `owner/offline_import/<paper:ref>/ok` → return `{imported, skipped}`.
7. **Backup/restore:** `exportBackup()` owner-only returns JSON for all three sheets. `restoreBackup(json)` owner-only validates shape, refuses non-empty sheets (`not_empty`), writes rows, appends audit `owner/restore/-/ok`. Intended flow: new clean spreadsheet → set `SPREADSHEET_ID` → `initialize` → `restoreBackup`.
8. **Guard page gate:** `doGet(?page=guard)` calls `assertGuard_()` before serving `Guard.html`; unauthorized accounts get a plain «غير مسموح» page.

## 6. STRIDE

| Threat | Control | How we test it |
|---|---|---|
| **S**poofing — guardian/guard impersonation | Guard deployment requires Google sign-in; `assertGuard_()` on every guard function; guardian actions need only an anonymous token (by design) | Local tests T10, T12; live non-allowlisted check |
| **T**ampering — guessing/altering OTP rows | OTP from CSPRNG (UUID-derived 6 digits with rejection sampling), HMAC stored, 5-minute expiry, single-use atomic under lock, 5 wrong attempts lock the request, per-token/class/global caps | Local tests T3–T9, T13–T14 |
| **R**epudiation — guard denies handover | Append-only `Audit_Log` (UTC, role, action, request id, result) for every request/confirm/deny/import | Local tests verify rows; live sheet inspection |
| **I**nformation disclosure — names/phones/OTPs leaking | No name/photo fields exist; guard API returns only code + class + expiry + requestId; raw code never written to Sheets/audit/logs; guard list reads raw code from 300 s cache only | Local tests T3, T10, T11, T16 |
| **D**enial of service — code spam locking classes / exhausting quota | Per-token limit 3/10 min, per-class pending cap 3, global daily cap 300, generic busy messages, bounded denial audit | Local tests T6–T9 |
| **E**levation of privilege — participant/guard calling owner/guard actions | Guard allowlist server-side before lookup; owner functions compare active = effective email; non-owner requests fail | Local tests T10, T18–T19 |

## 7. Known limitations

- **Not verified live yet:** local mock tests only at this stage; Google deployment, real OTP timing and guard Google sign-in are verified only when the owner runs the live smoke test in `RUNBOOK.md`.
- **Cache dependency for guard display:** the guard screen lists raw codes from `CacheService`; if Google evicts a cache entry early, that code disappears from the guard list before its 5-minute sheet expiry (the request still expires safely; the guardian can request a new code). Documented trade-off to keep raw OTPs out of persistent storage.
- **Delegated adult identity is not verified** beyond holding the one-time code; the guardian is responsible for sharing it with the right adult. No SMS/push is sent (no paid APIs).
- **Anonymous rate limiting** is per token + class + daily global cap; clearing browser storage yields a new token. No IPs or device IDs are collected.
- **OTP codes are 6 digits** (1,000,000 values) with 5-minute expiry, 5-attempt lock per request, and guard-only confirmation; this is designed for a gate workflow, not internet-scale authentication.
- **Free-tier quotas** for Apps Script/Sheets/CacheService are **UNVERIFIED** here; check official Google documentation before high-volume use.
- **Offline rows are entered manually** by the owner from paper forms; date is recorded, exact handover time is unknown (stored as date + 12:00Z placeholder).
