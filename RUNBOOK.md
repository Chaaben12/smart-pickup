# Runbook — Smart Pickup «أمانة» (Google Apps Script + Google Sheets)

Free tools only · synthetic data only · never put real personal data in the demo sheet.

## 1. First-time deployment (standalone script)

1. **Create the private demo spreadsheet**
   - Go to Google Sheets → blank spreadsheet → rename it `smart-pickup-demo`.
   - Keep sharing as **Restricted / only you**. Do not make the sheet public.
   - Copy the spreadsheet ID from the URL: `https://docs.google.com/spreadsheets/d/<SPREADSHEET_ID>/edit`.

2. **Create the Apps Script project**
   - Go to `https://script.google.com` → **New project** → rename to `smart-pickup`.
   - Replace `Code.gs` with [`apps-script/Code.gs`](apps-script/Code.gs).
   - Add an **HTML** file named exactly `Index` and paste [`apps-script/Index.html`](apps-script/Index.html).
   - Add a second **HTML** file named exactly `Guard` and paste [`apps-script/Guard.html`](apps-script/Guard.html).
   - Project Settings → check **Show "appsscript.json" manifest file in editor**, then replace it with [`apps-script/appsscript.json`](apps-script/appsscript.json). It sets timezone `Africa/Tunis`, V8, and least-privilege `oauthScopes` (`spreadsheets`, `userinfo.email`).

   > Alternative: bind the script to the sheet via **Extensions → Apps Script**. In that case the script can use `SpreadsheetApp.getActiveSpreadsheet()` and `SPREADSHEET_ID` is optional. Keep the property anyway so both modes work.

3. **Set Script Properties**
   - Project Settings → **Script Properties** → Add script properties:
     - `SPREADSHEET_ID` = your demo spreadsheet ID
     - `GUARD_EMAILS` = comma-separated Google account email(s) allowed to guard, e.g. `guard@synthetic.example` (trimmed + lowercased on the server; empty = nobody allowed; synthetic placeholder only in docs)
     - `CLASS_CODES` = comma-separated class codes, e.g. `1A,1B,2A,2B,3A,3B` (optional; defaults to `1A,1B,2A,2B,3A,3B`)
     - `OTP_HMAC_KEY` = leave blank; auto-generated (64 hex chars) on first use; never commit; never paste into the sheet, issues, or screenshots
   - Never commit the real spreadsheet ID, real guard emails, or any key. `.env.example` documents the names only.

4. **One-time initialization**
   - In the editor select function `initialize` → **Run**.
   - A Google authorization dialog appears:
     - **Review permissions** → choose the owner account.
     - If Google says the app is not verified, choose **Advanced → Go to smart-pickup (unsafe)** (expected for your own unverified script).
     - Select **all requested scopes** (Sheets, email to check the allowlist) → **Continue**.
     - If the authorization popup is blocked, copy the OAuth URL and open it in a new tab, complete consent, then click **Authorize access** again in the editor.
   - Editor log should show execution completed and no error. The spreadsheet now contains sheets `Pickups`, `Audit_Log`, `Offline_Log` with headers:
     - `Pickups`: `request_id`, `class_code`, `purpose`, `code_hmac`, `status`, `failed_attempts`, `created_at`, `expires_at`, `used_at`, `source`
     - `Audit_Log`: `utc_time`, `actor_role`, `action`, `target`, `result`
     - `Offline_Log`: `handover_ref`, `date`, `class_code`, `purpose`

5. **Deploy the public web app (guardian link)**
   - **Deploy → New deployment**.
   - Click the gear icon next to *Select type* → select **Web app**.
   - Description: e.g. `public - slice 1-2`.
   - **Execute as:** `Me (owner account)`.
   - **Who has access:** `Anyone`.
   - **Deploy** → copy the **Web app URL** (`https://script.google.com/macros/s/.../exec`).
   - The first deployment may ask to authorize access again; complete it.
   - Share that one URL with guardians.

6. **Deploy the guard web app**
   - **Deploy → New deployment** again on the **same** project.
   - Type **Web app**, Description e.g. `guard - slices 1-2`.
   - **Execute as:** `Me (owner account)`.
   - **Who has access:** `Anyone with a Google account` (not `Anyone`).
   - **Deploy** → copy this second deployment's URL.
   - The guard link is that URL with `?page=guard` appended:
     `https://script.google.com/macros/s/<GUARD_DEPLOYMENT_ID>/exec?page=guard`
   - Keep this link only for guards. Non-allowlisted Google accounts see a plain «غير مسموح» page.
   - Quick check: open the guard link signed in with an allowlisted account → should show «لوحة الحارس». Then set `GUARD_EMAILS` temporarily to a synthetic address, reload → expect «غير مسموح» on `?page=guard`; restore the real allowlist afterward.

## 2. Update an existing deployment (same URL)

1. Edit files in the Apps Script editor and **Save** (Ctrl+S).
2. **Deploy → Manage deployments**.
3. Click the **pencil (Edit)** icon on the active deployment.
4. **Version:** choose **New version**.
5. Update Description → **Deploy**.
6. The `/exec` URL stays the same. Confirm with a smoke test (Section 4).
7. **Repeat for the second deployment.** There are two active deployments (public and guard) pinned independently; updating one does not update the other. Update both to the same new version.
8. If the manifest (`appsscript.json`) changed (new scopes or timezone), complete the OAuth consent once in the editor after saving, then redeploy both deployments.

> If the version is not changed, `/exec` keeps serving the old code. Always pick **New version**.

## 3. Rollback

1. **Deploy → Manage deployments → Edit** the active deployment.
2. Choose the previous working **Version** → **Deploy** (same URL).
3. Verify with the smoke test.
4. If the bad version wrote malformed rows, restore the sheet from a backup (Section 6) or delete only the obviously synthetic test rows.

## 4. Smoke test (synthetic data only)

1. Open the web-app URL on a narrow/mobile viewport. Expect Arabic RTL page «أمانة — الاستلام الآمن» with: class dropdown, purpose radios (وصول / تفويض), button «أرسل الرمز».
2. Select a class code (e.g. `2A`) and purpose `arrival`, press «أرسل الرمز».
   - Expected: toast shows the 6-digit code and expiry time; code shown once only.
3. Open the **guard link** (`.../exec?page=guard` on the guard deployment) signed in with an allowlisted Google account.
   - Expected: Arabic RTL «لوحة الحارس — أمانة», table showing code + class + expiry only — no names, photos, purpose, or guardian data.
4. Guard selects the row and enters the code in the confirm form, presses «تأكيد التسليم».
   - Expected: message «تم التسليم ✓»; row disappears from guard list; `Pickups.status=used`; `Audit_Log` has `guard | confirm | <request_id> | ok`.
5. Guard tries to confirm the same code again.
   - Expected: message «تم استعمال هذا الرمز من قبل.» (`already_used`); status stays `used`.
6. Guard enters a wrong code 5 times for a pending request.
   - Expected: on the 5th wrong attempt, message «تم إيقاف هذا الرمز بعد محاولات خاطئة.». Request locked and disappears from guard list; `Audit_Log` row `guard | confirm | <request_id> | locked`.
7. Negative check (temporary, synthetic):
   - Change `GUARD_EMAILS` to `other@synthetic.example` and save.
   - Reload the guard link → expect plain «غير مسموح».
   - Restore the real allowlist value and save; reload → guard page works again.

## 5. Offline paper fallback smoke test

1. Use [`docs/offline-paper-form.md`](docs/offline-paper-form.md) printed form during an outage. Write rows: date, class, purpose (`arrival`/`delegation`), paper reference (e.g. `A01`, `A02`), guard signature.
2. After the outage, open `Offline_Log` tab in the private Google Sheet.
3. Paste rows below the header (`handover_ref`, `date`, `class_code`, `purpose`), one row per paper row. Use `arrival` or `delegation` for purpose.
4. In the Apps Script editor, run `importOfflineLog` (owner account only).
5. Check the returned `{imported, skipped}`; `skipped` counts invalid or duplicate rows (duplicates ignored, so re-running is safe).
6. In `Pickups`, each imported row has `request_id = paper:<handover_ref>`, `status = used`, `source = paper`; `Audit_Log` has `owner | offline_import | paper: | ok`.
7. Destroy the paper sheets after entry unless the school's retention policy requires keeping them.

## 6. Backup / restore smoke test

1. Run `exportBackup()` in the editor (owner only). Copy the returned JSON backup string.
2. Create a new blank Google Sheet (clean target).
3. Create a new Apps Script project bound to it, paste `Code.gs`, set `SPREADSHEET_ID` to the new sheet ID.
4. Run `initialize` → creates empty sheets with headers.
5. Run `restoreBackup(<json>)` with the backup string from step 1.
   - Expected: `{restored: {Pickups: N, Audit_Log: M, Offline_Log: K}}`; audit row `owner | restore | - | ok`.
6. Re-run `restoreBackup` → expect `not_empty` (sheets already have data).
7. Run `restoreBackup` with malformed JSON → expect `invalid_backup`.

## 7. Configuration limits

Edit constants in `apps-script/Code.gs` then deploy a new version. Current values:

```text
OTP_TTL_SECONDS 300 · OTP_MAX_ATTEMPTS 5
REQUEST_LIMIT_PER_WINDOW 3 · REQUEST_WINDOW_SECONDS 600
GLOBAL_DAILY_CODE_CAP 300 · GLOBAL_DAILY_DENIED_AUDIT_CAP 200
MAX_PENDING_PER_CLASS 3 · LIST_MAX_PENDING 100 · LOCK_TIMEOUT_MS 10000
TIMEZONE Africa/Tunis
```

Quotas for Apps Script / Sheets / CacheService on the free consumer tier: **UNVERIFIED** here — check official Google documentation before higher-volume use.

## 8. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `initialize()` returns `not_allowed` | Active Google user ≠ script owner, or active email is empty | Run as the sheet/script owner from the editor with one Google account; ensure both emails match. |
| `internal` error on first load | `SPREADSHEET_ID` missing/wrong, or sheet not accessible | Check Script Properties; confirm the value is the ID of the private demo sheet; run `initialize`; re-deploy if code changed. |
| Web app keeps showing old behavior | Deployment still on old version (there are two deployments) | Deploy → Manage deployments → Edit → **New version** → Deploy — update **both** public and guard deployments. |
| Guard link shows «غير مسموح» for the right guard | `GUARD_EMAILS` missing/empty, typo, or signed in with a different Google account | Check Script Properties (comma-separated allowlist, no real values in docs); confirm guard deployment shows `Anyone with a Google account`; check signed-in account; update deployment to new version after code changes. |
| Guard link opens the public page instead of «لوحة الحارس» | Missing `?page=guard` in the guard URL | Append `?page=guard` to the guard deployment's `/exec` URL. |
| `busy` message | Another write holds the script lock | Retry after a moment. |
| `rate_limited` / `global_cap` | Abuse limits reached | Wait for the window/day reset; use synthetic test data moderately. |
| Blank page or no list on phone | Old HTML still cached or script error | Hard-refresh the `/exec` page; check Apps Script **Executions** for errors. |
| Authorization popup blocked | Popup blocker | Open the OAuth URL in a normal browser tab and then retry the authorize button. |
| Auth consent shows “Google hasn't verified this app” | Normal for your own unpublished script | Advanced → Go to `<project>` (unsafe) → allow the requested scopes. Only do this for your own script. |
| Guardian gets code but guard list is empty | Code expired (>5 min), not cached, or class pending cap reached | Guardian requests a new code; check `GUARD_EMAILS` allowlist for guard page access. |

## 9. Do not

- Do not put real names, phone numbers, emails, OTPs, or any personal data in pickups, tests, screenshots, or prompts.
- Do not make the spreadsheet public or log raw OTPs/IPs/emails for debugging.
- Do not commit `.env`, real spreadsheet IDs of sensitive sheets, real guard emails, or keys.
- Do not push/publish the repo or deploy publicly to a wider audience without the owner's approval.