/**
 * Smart Pickup «أمانة» — Google Apps Script backend
 * Slice 1: guardian requests a 6-digit temporary code (arrival or delegation),
 *          guard sees ONLY active code + class and confirms handover once.
 * Slice 2: offline paper re-entry (Offline_Log → Pickups), backup and restore.
 *
 * Data: private Google Sheets (Pickups, Audit_Log, Offline_Log). Synthetic only.
 * Security: OTP is cryptographically random, valid 5 minutes, single-use under
 * LockService, stored ONLY as a keyed HMAC (key in Script Properties), locked
 * after 5 wrong codes, issuance rate-limited. Raw codes are never written to
 * Sheets, audit, or logs. Guard functions check GUARD_EMAILS before any lookup.
 */

const CONFIG_ = Object.freeze({
  OTP_LENGTH: 6,
  OTP_TTL_SECONDS: 300, // 5 minutes
  OTP_MAX_ATTEMPTS: 5, // lock the request after 5 wrong codes
  REQUEST_LIMIT_PER_WINDOW: 3, // per anonymous browser token
  REQUEST_WINDOW_SECONDS: 600, // 10 minutes
  GLOBAL_DAILY_CODE_CAP: 300,
  GLOBAL_DAILY_DENIED_AUDIT_CAP: 200,
  MAX_PENDING_PER_CLASS: 3,
  LIST_MAX_PENDING: 100,
  LOCK_TIMEOUT_MS: 10000,
  TIMEZONE: 'Africa/Tunis',
  DEFAULT_CLASS_CODES: ['1A', '1B', '2A', '2B', '3A', '3B']
});

const SHEET_HEADERS_ = Object.freeze({
  Pickups: ['request_id', 'class_code', 'purpose', 'code_hmac', 'status', 'failed_attempts', 'created_at', 'expires_at', 'used_at', 'source'],
  Audit_Log: ['utc_time', 'actor_role', 'action', 'target', 'result'],
  Offline_Log: ['handover_ref', 'date', 'class_code', 'purpose']
});

const SHEET_PICKUPS_ = 'Pickups';
const SHEET_AUDIT_ = 'Audit_Log';
const SHEET_OFFLINE_ = 'Offline_Log';

const UUID_RE_ = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CODE_RE_ = /^[0-9]{6}$/;
const CLASS_RE_ = /^[A-Z0-9]{1,4}$/;
const HANDOVER_REF_RE_ = /^[A-Za-z0-9_-]{1,32}$/;
const DATE_RE_ = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const HEX64_RE_ = /^[0-9a-f]{64}$/i;

const ERROR_MESSAGES_ = Object.freeze({
  invalid_request: 'الطلب غير صالح. حدّث الصفحة وحاول مرة أخرى.',
  invalid_class: 'اختر القسم من القائمة.',
  invalid_purpose: 'نوع الطلب غير صالح.',
  rate_limited: 'أرسلت طلبات كثيرة. انتظر قليلاً ثم حاول مرة أخرى.',
  global_cap: 'الخدمة مزدحمة حالياً. حاول بعد قليل.',
  class_busy: 'هذا القسم لديه طلبات كثيرة الآن. انتظر قليلاً أو اطلب من الحارس.',
  busy: 'الخدمة مشغولة الآن. حاول بعد لحظات.',
  not_allowed: 'غير مسموح.',
  not_found: 'الرمز غير موجود أو انتهت صلاحيته.',
  expired: 'انتهت صلاحية الرمز. اطلب رمزاً جديداً.',
  already_used: 'تم استعمال هذا الرمز من قبل.',
  wrong_code: 'الرمز غير صحيح.',
  locked: 'تم إيقاف هذا الرمز بعد محاولات خاطئة. اطلب رمزاً جديداً.',
  not_empty: 'الاستعادة تتطلب جداول فارغة. استعمل جدولاً جديداً.',
  invalid_backup: 'ملف النسخة الاحتياطية غير صالح.',
  internal: 'تعذّر إتمام العملية. حاول لاحقاً.'
});

/* ------------------------------------------------------------------ */
/* Web app entry point                                                */
/* ------------------------------------------------------------------ */

function doGet(e) {
  const page = String(e && e.parameter && e.parameter.page || '').toLowerCase();
  if (page === 'guard') {
    const auth = assertGuard_();
    if (!auth.ok) {
      noteDenied_('guard:' + auth.emailHash, 'guard', '-', auth.reason);
      const deniedHtml = '<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>غير مسموح</title></head>' +
        '<body style="font-family:Tahoma,Arial,sans-serif;background:#f2f5f1;color:#17211e;text-align:center;padding:48px 20px;">' +
        '<h1 style="color:#b42318;">غير مسموح</h1><p style="font-size:20px;">هذه الصفحة للحارس فقط.</p></body></html>';
      return HtmlService.createHtmlOutput(deniedHtml)
        .setTitle('غير مسموح')
        .addMetaTag('viewport', 'width=device-width, initial-scale=1');
    }
    return HtmlService.createHtmlOutputFromFile('Guard')
      .setTitle('لوحة الحارس — أمانة')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1')
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
  }
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('أمانة — الاستلام الآمن')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

/* ------------------------------------------------------------------ */
/* Public API (callable from the browser via google.script.run)       */
/* ------------------------------------------------------------------ */

/** Owner-only setup: create the three sheets with headers. */
function initialize() {
  try {
    if (!isOwner_()) return fail_('not_allowed');
    Object.keys(SHEET_HEADERS_).forEach(function (name) {
      getSheet_(name);
    });
    return ok_({ initialized: true });
  } catch (err) {
    logInternalError_(err, 'initialize');
    return fail_('internal');
  }
}

/** Returns a fresh random anonymous token. Not stored on the server. */
function getToken() {
  try {
    return ok_({ token: Utilities.getUuid().toLowerCase() });
  } catch (err) {
    logInternalError_(err, 'getToken');
    return fail_('internal');
  }
}

/** Purpose options for the guardian. */
function getPurpose() {
  return ok_({ purposes: ['arrival', 'delegation'] });
}

/** Class codes (no child names): Script Property CLASS_CODES or synthetic defaults. */
function getClasses() {
  try {
    return ok_({ classes: classCodes_() });
  } catch (err) {
    logInternalError_(err, 'getClasses');
    return fail_('internal');
  }
}

/**
 * Guardian requests a temporary code for a class.
 * purpose: 'arrival' (guardian at the gate) or 'delegation' (one-time code for
 * another adult). Returns the raw code ONCE; only its HMAC is stored.
 */
function requestCode(classCode, purpose, token) {
  try {
    const tokenNorm = normalizeToken_(token);
    if (!tokenNorm) return fail_('invalid_request');
    const tokenHash = hashToken_(tokenNorm);

    const klass = normalizeClassCode_(classCode);
    if (!klass) {
      noteDenied_(tokenHash, 'request', '-', 'denied_invalid_class');
      return fail_('invalid_class');
    }
    const purposeNorm = normalizePurpose_(purpose);
    if (!purposeNorm) {
      noteDenied_(tokenHash, 'request', '-', 'denied_invalid_purpose');
      return fail_('invalid_purpose');
    }

    if (rateLimitExceeded_('request:' + tokenHash, CONFIG_.REQUEST_LIMIT_PER_WINDOW, CONFIG_.REQUEST_WINDOW_SECONDS)) {
      noteDenied_(tokenHash, 'request', '-', 'denied_rate_limited');
      return fail_('rate_limited');
    }

    const lock = LockService.getScriptLock();
    if (!lock.tryLock(CONFIG_.LOCK_TIMEOUT_MS)) return fail_('busy');
    try {
      const now = Date.now();
      const rows = readObjects_(getSheet_(SHEET_PICKUPS_));
      let activeForClass = 0;
      rows.forEach(function (row) {
        if (String(row.class_code || '') !== klass) return;
        if (String(row.status || '') !== 'pending') return;
        if (Number(row.failed_attempts || 0) >= CONFIG_.OTP_MAX_ATTEMPTS) return;
        if (!(Date.parse(String(row.expires_at || '')) > now)) return;
        activeForClass += 1;
      });
      if (activeForClass >= CONFIG_.MAX_PENDING_PER_CLASS) {
        noteDeniedLocked_(tokenHash, 'request', '-', 'denied_class_busy');
        return fail_('class_busy');
      }
      if (!consumeGlobalCap_('request', CONFIG_.GLOBAL_DAILY_CODE_CAP)) {
        noteDeniedLocked_(tokenHash, 'request', '-', 'denied_global_cap');
        return fail_('global_cap');
      }

      const requestId = Utilities.getUuid().toLowerCase();
      const code = generateOtp6_();
      const createdAt = new Date(now).toISOString();
      const expiresAt = new Date(now + CONFIG_.OTP_TTL_SECONDS * 1000).toISOString();
      const hmac = computeCodeHmac_(requestId, klass, code);

      appendRowAsText_(getSheet_(SHEET_PICKUPS_), [
        requestId,
        klass,
        purposeNorm,
        hmac,
        'pending',
        0,
        createdAt,
        expiresAt,
        '',
        'live'
      ]);
      CacheService.getScriptCache().put(codeCacheKey_(requestId), code, CONFIG_.OTP_TTL_SECONDS);
      appendAuditUnsafe_('guardian', 'request_code', requestId, 'ok');
      return ok_({
        requestId: requestId,
        classCode: klass,
        purpose: purposeNorm,
        code: code,
        expiresAt: expiresAt
      });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    logInternalError_(err, 'requestCode');
    return fail_('internal');
  }
}

/* ------------------------------------------------------------------ */
/* Guard API — protected by server-side Google-account allowlist      */
/* ------------------------------------------------------------------ */

/**
 * Lists active pickups for the guard: ONLY code + class (+ expiry/id).
 * Never returns purpose, HMAC, guardian token, or any personal data.
 */
function getGuardPickups() {
  try {
    const auth = assertGuard_();
    if (!auth.ok) {
      noteDenied_('guard:' + auth.emailHash, 'guard', '-', auth.reason);
      return fail_('not_allowed');
    }

    const now = Date.now();
    const cache = CacheService.getScriptCache();
    const rows = readObjects_(getSheet_(SHEET_PICKUPS_));
    const pickups = [];
    rows.forEach(function (row) {
      const requestId = normalizeUuid_(row.request_id);
      if (!requestId) return;
      if (String(row.status || '') !== 'pending') return;
      if (Number(row.failed_attempts || 0) >= CONFIG_.OTP_MAX_ATTEMPTS) return;
      const expiresAt = String(row.expires_at || '');
      if (!(Date.parse(expiresAt) > now)) return;
      const code = cache.get(codeCacheKey_(requestId));
      if (!CODE_RE_.test(String(code || ''))) return;
      pickups.push({
        requestId: requestId,
        code: String(code),
        classCode: String(row.class_code || ''),
        expiresAt: expiresAt,
        createdAt: String(row.created_at || '')
      });
    });
    pickups.sort(function (a, b) {
      if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
      return a.requestId < b.requestId ? -1 : (a.requestId > b.requestId ? 1 : 0);
    });

    return ok_({
      pickups: pickups.slice(0, CONFIG_.LIST_MAX_PENDING).map(function (p) {
        return { requestId: p.requestId, code: p.code, classCode: p.classCode, expiresAt: p.expiresAt };
      }),
      serverNow: new Date(now).toISOString()
    });
  } catch (err) {
    logInternalError_(err, 'getGuardPickups');
    return fail_('internal');
  }
}

/**
 * Confirms one handover. Authorization is checked FIRST, before requestId or
 * code validation/lookup. Consumes the code atomically (single use); after 5
 * wrong codes the request is locked; after expiry it returns expired.
 */
function confirmPickup(requestId, code) {
  try {
    const auth = assertGuard_();
    if (!auth.ok) {
      noteDenied_('guard:' + auth.emailHash, 'confirm', '-', auth.reason);
      return fail_('not_allowed');
    }

    const requestNorm = normalizeUuid_(requestId);
    const codeNorm = typeof code === 'string' ? code.trim() : '';
    if (!requestNorm || !CODE_RE_.test(codeNorm)) return fail_('invalid_request');

    const lock = LockService.getScriptLock();
    if (!lock.tryLock(CONFIG_.LOCK_TIMEOUT_MS)) return fail_('busy');
    try {
      const sheet = getSheet_(SHEET_PICKUPS_);
      const values = sheet.getDataRange().getValues();
      const headers = (values[0] || []).map(function (h) { return String(h); });
      const idCol = headers.indexOf('request_id');
      const classCol = headers.indexOf('class_code');
      const hmacCol = headers.indexOf('code_hmac');
      const statusCol = headers.indexOf('status');
      const attemptsCol = headers.indexOf('failed_attempts');
      const expiresCol = headers.indexOf('expires_at');
      const usedAtCol = headers.indexOf('used_at');
      if (idCol === -1 || classCol === -1 || hmacCol === -1 || statusCol === -1 || attemptsCol === -1 || expiresCol === -1 || usedAtCol === -1) {
        throw new Error('bad_pickups_schema');
      }

      let rowIndex = -1;
      for (let i = 1; i < values.length; i++) {
        if (String(values[i][idCol] || '').trim().toLowerCase() === requestNorm) {
          rowIndex = i + 1;
          break;
        }
      }
      if (rowIndex === -1) return fail_('not_found');

      const row = values[rowIndex - 1];
      const cache = CacheService.getScriptCache();
      const status = String(row[statusCol] || '');
      const attempts = Number(row[attemptsCol] || 0);

      if (status === 'used') {
        appendAuditUnsafe_('guard', 'confirm', requestNorm, 'already_used');
        return fail_('already_used');
      }
      if (attempts >= CONFIG_.OTP_MAX_ATTEMPTS) return fail_('locked');

      const now = Date.now();
      if (!(Date.parse(String(row[expiresCol] || '')) > now)) {
        cache.remove(codeCacheKey_(requestNorm));
        appendAuditUnsafe_('guard', 'confirm', requestNorm, 'expired');
        return fail_('expired');
      }

      const classCode = String(row[classCol] || '');
      const expected = String(row[hmacCol] || '');
      const actual = computeCodeHmac_(requestNorm, classCode, codeNorm);
      if (!hmacEquals_(expected, actual)) {
        const nextAttempts = attempts + 1;
        sheet.getRange(rowIndex, attemptsCol + 1).setValue(nextAttempts);
        if (nextAttempts >= CONFIG_.OTP_MAX_ATTEMPTS) {
          cache.remove(codeCacheKey_(requestNorm));
          appendAuditUnsafe_('guard', 'confirm', requestNorm, 'locked');
          return fail_('locked');
        }
        appendAuditUnsafe_('guard', 'confirm', requestNorm, 'wrong_code');
        return fail_('wrong_code');
      }

      sheet.getRange(rowIndex, statusCol + 1).setValue('used');
      sheet.getRange(rowIndex, usedAtCol + 1).setValue(new Date(now).toISOString());
      cache.remove(codeCacheKey_(requestNorm));
      appendAuditUnsafe_('guard', 'confirm', requestNorm, 'ok');
      return ok_({ requestId: requestNorm, classCode: classCode, status: 'used' });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    logInternalError_(err, 'confirmPickup');
    return fail_('internal');
  }
}

/* ------------------------------------------------------------------ */
/* Owner API — offline paper re-entry, backup and restore             */
/* ------------------------------------------------------------------ */

/**
 * Owner-only: imports paper handovers pasted into Offline_Log.
 * Idempotent: each row gets request_id = "paper:<handover_ref>", so duplicates
 * and re-runs are skipped. Never accepts names, phones or any personal data.
 */
function importOfflineLog() {
  try {
    if (!isOwner_()) return fail_('not_allowed');
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) return fail_('busy');
    try {
      const values = getSheet_(SHEET_OFFLINE_).getDataRange().getValues();
      if (!values || values.length < 2) return ok_({ imported: 0, skipped: 0 });

      const existing = {};
      readObjects_(getSheet_(SHEET_PICKUPS_)).forEach(function (row) {
        const id = String(row.request_id || '').trim().toLowerCase();
        if (id) existing[id] = true;
      });

      let imported = 0;
      let skipped = 0;
      for (let i = 1; i < values.length; i++) {
        const row = values[i] || [];
        const ref = String(row[0] == null ? '' : row[0]).trim();
        const date = dateCellToIsoDate_(row[1]);
        const klass = normalizeClassCode_(row[2]);
        const purpose = normalizePurpose_(row[3]);
        if (!HANDOVER_REF_RE_.test(ref) || !date || !isRealIsoDate_(date) || !klass || !purpose) {
          skipped += 1;
          continue;
        }
        const requestId = 'paper:' + ref;
        const key = requestId.toLowerCase();
        if (existing[key]) {
          skipped += 1;
          continue;
        }
        const stamp = date + 'T12:00:00.000Z';
        appendRowAsText_(getSheet_(SHEET_PICKUPS_), [
          requestId,
          klass,
          purpose,
          '',
          'used',
          0,
          stamp,
          '',
          stamp,
          'paper'
        ]);
        appendAuditUnsafe_('owner', 'offline_import', requestId, 'ok');
        existing[key] = true;
        imported += 1;
      }
      return ok_({ imported: imported, skipped: skipped });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    logInternalError_(err, 'importOfflineLog');
    return fail_('internal');
  }
}

/** Owner-only: exports all sheets as a JSON string (no secrets, no raw OTPs). */
function exportBackup() {
  try {
    if (!isOwner_()) return fail_('not_allowed');
    const sheets = {};
    Object.keys(SHEET_HEADERS_).forEach(function (name) {
      const headers = SHEET_HEADERS_[name];
      const values = getSheet_(name).getDataRange().getValues();
      const rows = [];
      for (let i = 1; i < values.length; i++) {
        const row = values[i] || [];
        const out = [];
        let any = false;
        for (let c = 0; c < headers.length; c++) {
          const v = row[c];
          if (v !== '' && v !== null && typeof v !== 'undefined') any = true;
          out.push(v === null || typeof v === 'undefined' ? '' : String(v));
        }
        if (any) rows.push(out);
      }
      sheets[name] = rows;
    });
    const backup = {
      version: 1,
      exportedAt: new Date().toISOString(),
      sheets: sheets
    };
    return ok_({ backup: JSON.stringify(backup) });
  } catch (err) {
    logInternalError_(err, 'exportBackup');
    return fail_('internal');
  }
}

/**
 * Owner-only: restores a backup into a CLEAN spreadsheet (sheets must be empty
 * except headers). Run initialize first, then restoreBackup in the same project.
 */
function restoreBackup(backupJson) {
  try {
    if (!isOwner_()) return fail_('not_allowed');
    let parsed;
    try {
      parsed = JSON.parse(String(backupJson || ''));
    } catch (e) {
      return fail_('invalid_backup');
    }
    if (!parsed || parsed.version !== 1 || !parsed.sheets || typeof parsed.sheets !== 'object') {
      return fail_('invalid_backup');
    }

    const names = Object.keys(SHEET_HEADERS_);
    const data = {};
    for (let n = 0; n < names.length; n++) {
      const name = names[n];
      const headers = SHEET_HEADERS_[name];
      const rows = parsed.sheets[name];
      if (!Array.isArray(rows) || rows.length > 5000) return fail_('invalid_backup');
      const cleanRows = [];
      for (let r = 0; r < rows.length; r++) {
        const row = rows[r];
        if (!Array.isArray(row) || row.length !== headers.length) return fail_('invalid_backup');
        const cleanRow = [];
        for (let c = 0; c < row.length; c++) {
          const v = row[c];
          const t = typeof v;
          if (v !== null && t !== 'string' && t !== 'number' && t !== 'boolean') return fail_('invalid_backup');
          cleanRow.push(v === null ? '' : String(v));
        }
        cleanRows.push(cleanRow);
      }
      data[name] = cleanRows;
    }

    const lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) return fail_('busy');
    try {
      for (let n = 0; n < names.length; n++) {
        const name = names[n];
        if (getSheet_(name).getLastRow() > 1) return fail_('not_empty');
      }
      const counts = {};
      for (let n = 0; n < names.length; n++) {
        const name = names[n];
        const sheet = getSheet_(name);
        data[name].forEach(function (row) {
          appendRowAsText_(sheet, row);
        });
        counts[name] = data[name].length;
      }
      appendAuditUnsafe_('owner', 'restore', '-', 'ok');
      return ok_({ restored: counts });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    logInternalError_(err, 'restoreBackup');
    return fail_('internal');
  }
}

/* ------------------------------------------------------------------ */
/* Guard authorization                                                */
/* ------------------------------------------------------------------ */

/** Normalizes GUARD_EMAILS: split on commas/semicolons/whitespace, lowercase. */
function guardAllowlist_() {
  const raw = String(PropertiesService.getScriptProperties().getProperty('GUARD_EMAILS') || '');
  return raw.split(/[,;\s]+/)
    .map(function (s) { return s.trim().toLowerCase(); })
    .filter(function (s) { return s.length > 0; });
}

/**
 * Authorization check, called before any input validation or lookup.
 * Returns a hashed email for bounded denial auditing; never returns raw email.
 */
function assertGuard_() {
  const active = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
  const emailHash = hashToken_(active || 'no-email');
  if (!active) return { ok: false, reason: 'denied_no_email', emailHash: emailHash };
  const allow = guardAllowlist_();
  if (allow.length === 0) return { ok: false, reason: 'denied_empty_allowlist', emailHash: emailHash };
  if (allow.indexOf(active) === -1) return { ok: false, reason: 'denied_not_allowlisted', emailHash: emailHash };
  return { ok: true, emailHash: emailHash };
}

function isOwner_() {
  const active = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
  const owner = String(Session.getEffectiveUser().getEmail() || '').trim().toLowerCase();
  return !!active && !!owner && active === owner;
}

/* ------------------------------------------------------------------ */
/* Classes and OTP helpers                                            */
/* ------------------------------------------------------------------ */

function classCodes_() {
  const raw = String(PropertiesService.getScriptProperties().getProperty('CLASS_CODES') || '');
  const parts = raw.split(/[,;\s]+/)
    .map(function (s) { return s.trim().toUpperCase(); })
    .filter(function (s) { return CLASS_RE_.test(s); });
  const seen = {};
  const unique = [];
  parts.forEach(function (c) {
    if (!seen[c]) { seen[c] = true; unique.push(c); }
  });
  return unique.length ? unique : CONFIG_.DEFAULT_CLASS_CODES.slice();
}

function normalizeClassCode_(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim().toUpperCase();
  if (!CLASS_RE_.test(v)) return null;
  return classCodes_().indexOf(v) === -1 ? null : v;
}

function normalizePurpose_(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  return (v === 'arrival' || v === 'delegation') ? v : null;
}

function normalizeToken_(token) {
  if (typeof token !== 'string') return null;
  const value = token.trim().toLowerCase();
  return UUID_RE_.test(value) ? value : null;
}

function normalizeUuid_(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  return UUID_RE_.test(v) ? v : null;
}

/**
 * Cryptographically strong 6-digit code derived from random UUIDs with
 * rejection sampling to avoid modulo bias (46.5% of 32-bit space excluded).
 */
function generateOtp6_() {
  const space = 4294967296;
  const limit = Math.floor(space / 1000000) * 1000000; // 4,294,000,000
  for (let i = 0; i < 64; i++) {
    const hex = Utilities.getUuid().replace(/-/g, '').slice(0, 8);
    const n = parseInt(hex, 16);
    if (isFinite(n) && n >= 0 && n < limit) {
      return ('000000' + String(n % 1000000)).slice(-6);
    }
  }
  throw new Error('otp_generation_failed');
}

/** HMAC key: auto-generated once (64 hex chars) in Script Properties. */
function getOtpKey_() {
  const props = PropertiesService.getScriptProperties();
  let key = String(props.getProperty('OTP_HMAC_KEY') || '');
  if (!HEX64_RE_.test(key)) {
    key = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').toLowerCase();
    props.setProperty('OTP_HMAC_KEY', key);
  }
  return key;
}

function computeCodeHmac_(requestId, classCode, code) {
  const value = String(requestId) + '|' + String(classCode) + '|' + String(code);
  const bytes = Utilities.computeHmacSha256Signature(value, getOtpKey_());
  return bytesToHex_(bytes);
}

function hmacEquals_(a, b) {
  const x = String(a || '').toLowerCase();
  const y = String(b || '').toLowerCase();
  if (x.length !== 64 || y.length !== 64 || x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

function codeCacheKey_(requestId) {
  return 'sp:otp:' + String(requestId);
}

/* ------------------------------------------------------------------ */
/* Rate limiting, caps and audit                                      */
/* ------------------------------------------------------------------ */

/** TTL counter in CacheService (window refreshes on each hit). Returns true when over the limit. */
function rateLimitExceeded_(bucket, limit, windowSeconds) {
  const cache = CacheService.getScriptCache();
  const key = 'rl:' + bucket;
  const current = Number(cache.get(key) || 0);
  if (current >= limit) return true;
  cache.put(key, String(current + 1), windowSeconds);
  return false;
}

/** Daily global counter in Script Properties. Call only while holding the lock. */
function consumeGlobalCap_(action, cap) {
  const props = PropertiesService.getScriptProperties();
  const key = 'cap:' + action;
  const today = todayTunis_();
  const raw = String(props.getProperty(key) || '');
  const parts = raw.split(':');
  let day = parts[0];
  let count = Number(parts[1] || 0);
  if (day !== today) {
    day = today;
    count = 0;
  }
  if (count >= cap) return false;
  count += 1;
  props.setProperty(key, day + ':' + count);
  return true;
}

/** Append one audit row. Caller must hold the script lock. */
function appendAuditUnsafe_(actorRole, action, target, result) {
  appendRowAsText_(getSheet_(SHEET_AUDIT_), [
    new Date().toISOString(),
    actorRole,
    action,
    String(target || '-').slice(0, 64),
    String(result || 'unknown').slice(0, 64)
  ]);
}

/** Bounded audit for denied requests (once per key/action/reason per 10 min + daily cap). */
function noteDenied_(keyBase, action, target, reason) {
  try {
    const cache = CacheService.getScriptCache();
    const key = 'deny:' + keyBase + ':' + action + ':' + reason;
    if (cache.get(key)) return;
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(2000)) return;
    try {
      noteDeniedLocked_(keyBase, action, target, reason);
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    logInternalError_(err, 'noteDenied');
  }
}

/** Same as noteDenied_ but called while already holding the script lock. */
function noteDeniedLocked_(keyBase, action, target, reason) {
  try {
    const cache = CacheService.getScriptCache();
    const key = 'deny:' + keyBase + ':' + action + ':' + reason;
    if (cache.get(key)) return;
    cache.put(key, '1', 600);
    if (!consumeGlobalCap_('audit_denied', CONFIG_.GLOBAL_DAILY_DENIED_AUDIT_CAP)) return;
    const role = (action === 'guard' || action === 'confirm') ? 'guard' : 'guardian';
    appendAuditUnsafe_(role, action, target, reason);
  } catch (err) {
    logInternalError_(err, 'noteDeniedLocked');
  }
}

/* ------------------------------------------------------------------ */
/* Spreadsheet access                                                 */
/* ------------------------------------------------------------------ */

function getSheet_(name) {
  const headers = SHEET_HEADERS_[name];
  if (!headers) throw new Error('unknown_sheet');
  const ss = getSpreadsheet_();
  let sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    const maxRows = Math.max(sheet.getMaxRows(), 1000);
    sheet.getRange(1, 1, maxRows, headers.length).setNumberFormat('@'); // plain text
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

/** Appends one row as plain text, avoiding date/code auto-conversion. */
function appendRowAsText_(sheet, values) {
  const rowNumber = sheet.getLastRow() + 1;
  if (rowNumber > sheet.getMaxRows() && typeof sheet.insertRowsAfter === 'function') {
    sheet.insertRowsAfter(sheet.getMaxRows(), rowNumber - sheet.getMaxRows());
  }
  const range = sheet.getRange(rowNumber, 1, 1, values.length);
  range.setNumberFormat('@');
  range.setValues([values]);
}

/** Bound spreadsheet if available, otherwise the ID stored in Script Properties. */
function getSpreadsheet_() {
  const props = PropertiesService.getScriptProperties();
  const id = String(props.getProperty('SPREADSHEET_ID') || '').trim();
  if (id) return SpreadsheetApp.openById(id);
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (!active) throw new Error('no_spreadsheet_configured');
  return active;
}

function readObjects_(sheet) {
  const values = sheet.getDataRange().getValues();
  if (!values || values.length < 2) return [];
  const headers = values[0].map(function (h) { return String(h); });
  const rows = [];
  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    let allEmpty = true;
    for (let c = 0; c < row.length; c++) {
      if (row[c] !== '' && row[c] !== null && typeof row[c] !== 'undefined') {
        allEmpty = false;
        break;
      }
    }
    if (allEmpty) continue;
    const obj = {};
    for (let c = 0; c < headers.length; c++) obj[headers[c]] = row[c];
    rows.push(obj);
  }
  return rows;
}

/* ------------------------------------------------------------------ */
/* Date, hashing and response helpers                                 */
/* ------------------------------------------------------------------ */

function todayTunis_() {
  return Utilities.formatDate(new Date(), CONFIG_.TIMEZONE, 'yyyy-MM-dd');
}

function spreadsheetTimeZone_() {
  try {
    const tz = getSpreadsheet_().getSpreadsheetTimeZone();
    return tz ? String(tz) : CONFIG_.TIMEZONE;
  } catch (err) {
    return CONFIG_.TIMEZONE;
  }
}

/** Normalizes an Offline_Log date cell (string or Sheets Date) to "YYYY-MM-DD" or ''. */
function dateCellToIsoDate_(value) {
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, spreadsheetTimeZone_(), 'yyyy-MM-dd');
  }
  const s = String(value == null ? '' : value).trim();
  return DATE_RE_.test(s) ? s : '';
}

function isRealIsoDate_(s) {
  if (!DATE_RE_.test(String(s || ''))) return false;
  const d = new Date(String(s) + 'T00:00:00.000Z');
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** SHA-256 hex of a token/email. Used for cache keys only, never stored in Sheets. */
function hashToken_(token) {
  return bytesToHex_(Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    token,
    Utilities.Charset.UTF_8
  ));
}

function bytesToHex_(bytes) {
  return bytes.map(function (b) {
    const v = (b < 0 ? b + 256 : b).toString(16);
    return v.length === 1 ? '0' + v : v;
  }).join('');
}

function ok_(data) {
  return { ok: true, data: data || {} };
}

function fail_(code) {
  return {
    ok: false,
    error: {
      code: code,
      message: ERROR_MESSAGES_[code] || ERROR_MESSAGES_.internal
    }
  };
}

/** Server-side log for debugging. Never pass tokens, codes, emails or IPs. */
function logInternalError_(err, where) {
  try {
    const msg = err && err.message ? String(err.message).slice(0, 200) : 'unknown';
    console.error('[smart-pickup] ' + where + ': ' + msg);
  } catch (ignored) {
    // logging must never break the response
  }
}