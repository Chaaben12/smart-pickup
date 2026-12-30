# Smart Pickup — «أمانة»

> Guardian signals arrival at school → guard sees ONLY temporary OTP + class (no child names/photos) → one-time OTP for delegated picker → audit log → paper fallback when offline.
>
> **Demo project · 100% synthetic data · free tools only · no real personal data.**

## Status

| Slice | Scope | State |
|---|---|---|
| **1 — Online OTP flow** | `getToken`, `getClasses`, `requestCode`, `getGuardPickups`, `confirmPickup` · HMAC-only storage · 5-min expiry · single-use · lock after 5 wrong codes · rate limits | **Built** |
| **2 — Offline paper re-entry** | `importOfflineLog` (owner-only, idempotent), `exportBackup`, `restoreBackup`, printed paper form | **Built** |
| **Docs** | README, SECURITY, RUNBOOK, Mermaid diagram | **Built** |

The live web-app URL and private demo spreadsheet are not committed to this repository. See `RUNBOOK.md` for a reproducible deploy.

## What it does

- Guardian opens **one public link** (`.../exec`), picks a class code (e.g. `2A`, no child names) and requests:
  - **«أنا وصلت — أعطني الرمز»** (arrival) — guardian is present at the gate
  - **«رمز لتوكيل شخص آخر»** (delegation) — one-time code shared out-of-band with another adult
- Server validates input, applies rate limits, generates a **6-digit cryptographically random OTP** valid **5 minutes**, stores **only its HMAC-SHA256** (key in Script Properties), and returns the raw code once to the guardian's browser.
- Guard opens the **guard deployment** (`.../exec?page=guard`, Google sign-in + `GUARD_EMAILS` allowlist). The guard sees only active **temporary code + class** (+ countdown) — never names, photos, guardian data, or child data.
- Guard compares the code shown by the adult with the card and presses **«تم التسليم»**. Server re-checks authorization first, then expiry, lock status, and HMAC; single-use is consumed atomically under `LockService`.
- Every request/confirmation/denial/import is written to `Audit_Log` without codes, tokens, emails, IPs, or device IDs.
- If the internet is down: the guard uses the **printed paper form** (`docs/offline-paper-form.md`). Afterwards the owner pastes the paper rows into `Offline_Log` and runs `importOfflineLog` (owner-only, idempotent) to record them in `Pickups`.
- Arabic RTL UI with large buttons and plain Arabic messages.

## Architecture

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

Full diagrams, trust-boundary table, STRIDE, and sequence diagram: [`docs/design.md`](docs/design.md).

## Security highlights

- **Authorization-first guard flow**: `assertGuard_()` runs first in every guard function and before serving `?page=guard` — before validating or looking up `requestId`/`code`. Same generic `not_allowed` error whether target exists or not. Empty email or empty allowlist denies everyone.
- **No raw OTPs stored**: `Pickups.code_hmac` holds only HMAC-SHA256(`requestId|class|code`, `OTP_HMAC_KEY`). Raw codes exist only in the API response to the guardian's browser and in `CacheService` (≤300 s) for guard display.
- **Single-use under lock**: `confirmPickup` consumes the code atomically inside `LockService`; reusing an already-used code returns `already_used`.
- **5-minute expiry**: codes past `expires_at` return `expired` and cannot be used.
- **Lock after 5 wrong codes**: `failed_attempts` increments per wrong code; at 5 the request is locked and disappears from the guard list.
- **Rate limits**: per-token 3 requests / 10 minutes, per-class 3 active pending codes, global daily cap 300 codes.
- **Audit log**: UTC time, role, action, target, result only. No raw OTPs, tokens, emails, IPs, device IDs, or stack traces.
- **HMAC-compare**: constant-time comparison to prevent timing attacks.
- **Offline paper import**: owner-only, idempotent (`paper:<ref>` dedupe), skips invalid rows.
- **Backup/restore**: owner-only; restore refuses non-empty sheets (`not_empty`) and malformed backups (`invalid_backup`).

See [`SECURITY.md`](SECURITY.md) for the threat model and known limitations.

## Project structure

```text
smart-pickup/
├── apps-script/
│   ├── Code.gs             # Apps Script backend (Slices 1–2)
│   ├── Index.html          # Arabic RTL guardian UI
│   ├── Guard.html          # Arabic RTL guard UI (code + class only)
│   ├── Summary.html        # Arabic RTL summary/review UI
│   └── appsscript.json     # Manifest (V8, Africa/Tunis, least-privilege oauthScopes)
├── data/mock/              # Clearly synthetic demo rows
│   ├── pickups.json
│   └── audit-log.csv
├── docs/
│   ├── definition.md       # Approved scope + acceptance tests
│   ├── design.md           # Architecture, data model, STRIDE
│   └── offline-paper-form.md # Printed paper form for offline fallback
├── tests/
│   └── local-tests.mjs     # In-memory mock tests
├── .env.example            # Script Properties names (no secrets)
├── .gitignore
├── README.md
├── RUNBOOK.md
└── SECURITY.md
```

## Verify locally

Local tests run the real `apps-script/Code.gs` inside Node with in-memory mocks. They are **mock tests, not a live Apps Script run**.

```bash
node tests/local-tests.mjs
```

## Deploy in short

1. Create a private Google Sheet for the demo.
2. Create an Apps Script project, add `Code.gs`, `Index.html`, `Guard.html`, and `appsscript.json`.
3. Set Script Properties `SPREADSHEET_ID`, `GUARD_EMAILS`, `CLASS_CODES` (see `.env.example`).
4. Run `initialize` once as the sheet owner.
5. Deploy public Web app: **Execute as: Me**, **Who has access: Anyone**.
6. Deploy guard Web app: **Execute as: Me**, **Who has access: Anyone with a Google account**; guard link is that deployment's `/exec?page=guard`.
7. Redeploy both deployments with **New version** after any code change. Verify with synthetic data only.

Detailed steps, update/rollback, backup and troubleshooting: [`RUNBOOK.md`](RUNBOOK.md).

## Data & privacy

- Use only obviously synthetic data (`data/mock/` is a starting point).
- Never enter real names, phone numbers, emails, OTPs, or any personal data.
- The demo spreadsheet stays private to the owner; only the web app (executing as owner) reads/writes it.

## Scope status

Both approved slices are built. No extra features are planned beyond this scope.

## CV bullets (English, evidence-based)

- Built a serverless guardian-to-guard pickup web app on Google Apps Script + Google Sheets with Arabic RTL mobile UI, server-side authorization, HMAC-based OTP storage, rate limiting, and audit logging.
- Hardened public endpoints with per-token rate limits, global daily caps, bounded denial auditing, LockService race protection, single-use 5-minute OTPs, and lock-after-5-wrong-attempts.
- Built a guard web app with Google sign-in, Script-Property email allowlist (`assertGuard_()` before any lookup), returning only code + class + expiry, and audit logging without storing OTPs or personal data.
- Implemented offline paper fallback with owner-only idempotent re-entry, backup/restore into clean sheets, and refusal of non-empty restore targets.
- Deployed and verified public and guard flows end-to-end on free Google Apps Script web apps with synthetic test data; documented threat model (STRIDE), runbook, and security limitations.