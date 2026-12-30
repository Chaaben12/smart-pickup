# Smart Pickup «أمانة» — Offline Paper Form (نماذج الاستلام الورقية)

Use this form when the internet or power is down at the gate. Print several copies and keep them with the guard.
Do not write child names, phone numbers, or any personal data beyond the class code and a handover reference. Use the class codes only.

## Form (print one row per handover)

```
التاريخ (YYYY-MM-DD): __________     القسم: ______     الغرض: ☐ وصول   ☐ تفويض

رقم التسليم الورقي (3 أحرف/أرقام): _______     الوقت التقريبي: ______

رمز مؤقت إن وُجد (اختياري): ______

توقيع الحارس: __________________     ملاحظة: ______________________________
```

## Paper procedure (guard)

1. Ask the adult for the class and the temporary code shown on their phone (if the app is reachable on their phone) or their paper reference from the guardian.
2. If the app is unreachable, verify the adult using the school's existing paper authorization list (kept by the school, not in this repo).
3. Write one row per handover: date, class, purpose (`وصول` if the guardian is present, `تفويض` if it is a delegated adult), a unique paper reference (e.g. `A01`, `A02`), and sign.
4. Do not write child names, guardian names, phone numbers, or codes on the paper if avoidable; if a code is written, destroy the paper after entry (see retention).
5. At the end of the outage, give the sheets to the owner.

## Re-entry by the owner (online again)

1. Open the private Google Sheet `smart-pickup-demo` → `Offline_Log` tab.
2. Paste rows below the header (`handover_ref`, `date`, `class_code`, `purpose`), one row per paper row. Use `arrival` or `delegation` for purpose.
3. In the Apps Script editor, run `importOfflineLog` (owner account only).
4. Check the returned `{imported, skipped}`; `skipped` counts invalid or duplicate rows (duplicates are ignored, so re-running is safe).
5. In `Pickups`, each imported row has `request_id = paper:<handover_ref>`, `status = used`, `source = paper`; `Audit_Log` has `owner | offline_import | paper:<ref> | ok`.
6. Destroy the paper sheets after entry unless the school's retention policy requires keeping them.

## Example (synthetic)

```
handover_ref,date,class_code,purpose
A01,2026-12-30,2A,arrival
A02,2026-12-30,1B,delegation
```
