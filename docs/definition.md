# Smart Pickup «أمانة» — Step 1: Definition (APPROVED scope)

> Synthetic data only. No real personal data anywhere (code, logs, tests, screenshots, prompts, Git history).
> Scope source: `AGENTS.md` + `LEARNING-PLAN.md`.

## 1. Users

| User | Goal | Constraint |
|---|---|---|
| Guardian (parent / authorized adult) | Signal arrival at school and get a temporary pickup code for a class; or issue a one-time delegation code for another adult | One public link, no account, no child name or photo, phone-friendly, Arabic RTL |
| Delegated adult | Pick up a child on behalf of the guardian | Holds the one-time code shared by the guardian; no personal data stored |
| Guard (school gate staff) | See active pickups as **code + class only** and confirm handover in one click | Guard page behind Google sign-in + server allowlist, one action per card, big readable text |
| Owner (you) | Deploy, configure, backup, restore, enter paper (offline) records | Free tools only, synthetic data only |

## 2. Main flow

1. Guardian opens the single public link (`Index.html`), picks a **class code** (e.g. `2A`, no child names) and presses:
   - **«أنا وصلت — أعطني الرمز»** (arrival), or
   - **«رمز لتوكيل شخص آخر»** (one-time delegation OTP for another adult).
2. Server validates class/purpose, applies rate limits, generates a 6-digit cryptographically random OTP valid **5 minutes**, stores **only its HMAC-SHA256** (key in Script Properties), and returns the raw code once to the guardian's browser.
3. The guardian shows/shares the code. For delegation, the guardian shares the one-time code with the delegated adult (out of band, no SMS/WhatsApp API).
4. Guard opens the **guard deployment** (`.../exec?page=guard`, Google sign-in + `GUARD_EMAILS` allowlist). The guard sees only active **temporary code + class** (+ countdown) — never names, photos, guardian data, or child data.
5. Guard compares the code shown by the adult with the card and presses **«تم التسليم»**. Server re-checks guard authorization first, then expiry, lock status, and HMAC; single-use is consumed atomically under `LockService`.
6. Every request/confirmation/denial/import is written to `Audit_Log` without codes, tokens, emails, IPs, or device IDs.
7. If the internet is down: the guard uses the **printed paper form** (`docs/offline-paper-form.md`). Afterwards the owner pastes the paper rows into `Offline_Log` and runs `importOfflineLog` (owner-only, idempotent) to record them in `Pickups`.

## 3. Data stored (and NOT stored)

| Sheet | Field | Why | Retention |
|---|---|---|---|
| `Pickups` | `request_id` (random UUID; `paper:<ref>` for offline rows) | Reference | Demo life; synthetic only |
| `Pickups` | `class_code` (from server class list, e.g. `2A`) | Route pickup to the right class | Demo life |
| `Pickups` | `purpose` (`arrival` / `delegation`) | Audit/statistics only; **not returned to guard** | Demo life |
| `Pickups` | `code_hmac` (HMAC-SHA256 of `request_id|class_code|code`) | Verify OTP without storing it | Demo life |
| `Pickups` | `status` (`pending` / `used`) | Single-use enforcement | Demo life |
| `Pickups` | `failed_attempts` (0–5) | Lock request after 5 wrong codes | Demo life |
| `Pickups` | `created_at`, `expires_at`, `used_at` (UTC ISO) | 5-minute expiry + audit evidence | Demo life |
| `Pickups` | `source` (`live` / `paper`) | Distinguish app vs offline-recorded handovers | Demo life |
| `Audit_Log` | `utc_time`, `actor_role`, `action`, `target`, `result` | Accountability (guardian/guard/owner) | Demo life |
| `Offline_Log` | `handover_ref`, `date`, `class_code`, `purpose` | Owner-only paste area for paper rows | Cleared after import |

**Never stored / never logged:** child names or photos, guardian names/phones/emails, IP addresses, device identifiers, raw anonymous tokens, raw OTP values in Sheets, stack traces. Raw codes exist only in the one API response to the guardian's browser and briefly in `CacheService` (≤300 s) so the guard screen can list active codes + classes; persistent storage has only HMAC.

## 4. Acceptance tests (Given / When / Then)

1. **Arrival code — accept + hash only:** Given a valid class, purpose `arrival`, and anonymous browser token, When the guardian requests a code, Then a 6-digit code is returned once, `Pickups` has a `pending` row with `expires_at` = +5 minutes, `code_hmac` is a 64-hex HMAC that is not the raw code, and no sheet/audit/log cell contains the raw code.
2. **Delegation one-time code:** Given purpose `delegation`, When requested, Then the same OTP rules apply and the guard view still shows only code + class (not purpose), and the code can be used exactly once.
3. **Wrong code lock:** Given a pending request, When the guard submits a wrong code 5 times, Then `failed_attempts` reaches 5, further attempts return `locked`, the request disappears from the guard list, and the lock is audited.
4. **Expired / reused code:** Given a pending code older than 5 minutes, When confirmed, Then it returns `expired` and cannot be used. Given a code already used once, When confirmed again, Then it returns `already_used` and the status stays `used`.
5. **Guard-only access:** Given no email, empty allowlist, or non-allowlisted account, When calling `getGuardPickups` / `confirmPickup` or opening `?page=guard`, Then the answer is generic `not_allowed` / plain «غير مسموح» before any input lookup, and a bounded denial is audited with `actor_role=guard` (no raw email).
6. **Guard sees only code + class:** Given active pickups, When the guard lists them, Then each item contains only `requestId`, 6-digit `code`, `classCode`, `expiresAt` — no purpose, HMAC, guardian token, or any name/photo field.
7. **Limits:** Given a token exceeding 3 requests / 10 minutes, a class with 3 active pending codes, or the daily global cap, When requesting, Then the request is refused with a plain Arabic message and audited (bounded for denials).
8. **Offline paper + re-entry:** Given the printed paper form is used during an outage, When the owner pastes rows into `Offline_Log` and runs `importOfflineLog`, Then valid rows become `used`/`paper` pickups with `paper:<ref>` IDs, audit rows are written, invalid rows are skipped, and re-running imports nothing twice. Non-owners cannot import.
9. **Backup / restore:** Given `exportBackup` output, When `restoreBackup` runs into a clean spreadsheet, Then counts match and audit is appended; non-empty targets are refused with `not_empty`; malformed backups are refused with `invalid_backup`.
10. **Negative input:** Given bad class, bad purpose, bad token, bad UUID or non-6-digit code, Then the server returns a generic safe error and writes no pickup/raw code.

## 5. Roles and permissions

| Role | May do | May not do |
|---|---|---|
| Guardian (anonymous browser token) | List classes, request arrival/delegation code for a class | List guard pickups, confirm handover, see other codes, import offline rows, backup/restore |
| Guard (Google account in `GUARD_EMAILS`) | List active code + class, confirm handover | See names/purposes/tokens/HMACs, create codes, import offline rows, backup/restore |
| Owner (script owner) | Initialize, import offline rows, export/restore backup, configure Script Properties | Bypass OTP expiry/single-use silently |
| System | Expire/lock/consume codes, audit | Store raw OTPs in Sheets |

## 6. Out of scope (do not build without asking)

Child names/photos, real student records, SMS/WhatsApp/push APIs, paid services, native mobile app, QR/camera scanning, payments, extra dashboards, AWS/cloud infrastructure. Manual Google deployment steps are documented in `RUNBOOK.md`.
