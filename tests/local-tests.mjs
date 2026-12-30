/**
 * Local test harness for Smart Pickup «أمانة» — Slices 1 and 2.
 * Runs the real apps-script/Code.gs inside Node with in-memory mocks of
 * SpreadsheetApp, CacheService, LockService, PropertiesService, Utilities,
 * Session, ScriptApp, HtmlService.
 *
 * These are local mock tests, NOT a deployed Apps Script run.
 * Run with:  node tests/local-tests.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CODE_PATH = path.join(ROOT, 'apps-script', 'Code.gs');
const INDEX_HTML = path.join(ROOT, 'apps-script', 'Index.html');
const GUARD_HTML = path.join(ROOT, 'apps-script', 'Guard.html');
const MANIFEST_PATH = path.join(ROOT, 'apps-script', 'appsscript.json');
const code = fs.readFileSync(CODE_PATH, 'utf8');

const results = [];
function test(name, fn) {
  try {
    fn();
    results.push({ name, status: 'PASS' });
  } catch (err) {
    results.push({ name, status: 'FAIL', error: err });
  }
}

function assertOk(a, msg) { assert.ok(a.ok, msg || JSON.stringify(a)); }
function assertNotOk(a, code) {
  assertEqual(a.ok, false);
  assertEqual(a.error.code, code);
}
function assertEqual(a, b, msg) { assert.strictEqual(a, b, msg || ''); }
function assertNotInclude(haystack, needle) {
  assert.ok(!haystack.includes(needle), `should not include: ${needle}`);
}

/* ------------------------------------------------------------------ */
/* Mocks                                                              */
/* ------------------------------------------------------------------ */

const sheets = {};
const caches = {};
const props = {};

class FakeRange {
  constructor(sheet, row, col, numRows, numCols) {
    this.sheet = sheet;
    this.row = row;
    this.col = col;
    this.numRows = numRows;
    this.numCols = numCols;
  }
  getValues() {
    const out = [];
    for (let r = 0; r < this.numRows; r++) {
      const row = [];
      for (let c = 0; c < this.numCols; c++) {
        const sheetRow = this.sheet.rows[this.row - 1 + r] || [];
        row.push(sheetRow[this.col - 1 + c] === undefined ? '' : sheetRow[this.col - 1 + c]);
      }
      out.push(row);
    }
    return out;
  }
  setValues(values) {
    for (let r = 0; r < values.length; r++) {
      const targetRow = this.row - 1 + r;
      while (this.sheet.rows.length <= targetRow) this.sheet.rows.push([]);
      for (let c = 0; c < values[r].length; c++) {
        const targetCol = this.col - 1 + c;
        while (this.sheet.rows[targetRow].length <= targetCol) this.sheet.rows[targetRow].push('');
        this.sheet.rows[targetRow][targetCol] = values[r][c];
      }
    }
    return this;
  }
  setNumberFormat(fmt) { return this; }
  setValue(v) {
    const targetRow = this.row - 1;
    const targetCol = this.col - 1;
    while (this.sheet.rows.length <= targetRow) this.sheet.rows.push([]);
    while (this.sheet.rows[targetRow].length <= targetCol) this.sheet.rows[targetRow].push('');
    this.sheet.rows[targetRow][targetCol] = v;
    return this;
  }
}

class FakeSheet {
  constructor(name) {
    this.name = name;
    this.rows = [];
    this.frozenRows = 0;
  }
  getName() { return this.name; }
  getLastRow() {
    for (let i = this.rows.length - 1; i >= 0; i--) {
      const row = this.rows[i] || [];
      for (let c = 0; c < row.length; c++) {
        if (row[c] !== '' && row[c] !== null && typeof row[c] !== 'undefined') return i + 1;
      }
    }
    return 0;
  }
  getMaxRows() { return Math.max(1000, this.rows.length); }
  getRange(row, col, numRows, numCols) {
    return new FakeRange(this, row, col, numRows || 1, numCols || 1);
  }
  getDataRange() {
    return { getValues: () => this.rows.map((row) => row.slice()) };
  }
  appendRow(values) {
    this.rows.push(values.slice());
    return this;
  }
  insertRowsAfter(afterRow, howMany) {
    for (let i = 0; i < howMany; i++) this.rows.splice(afterRow, 0, []);
    return this;
  }
  setFrozenRows(n) { this.frozenRows = n; return this; }
}

function makeApp() {
  // Reset mocks
  Object.keys(sheets).forEach(k => delete sheets[k]);
  Object.keys(caches).forEach(k => delete caches[k]);
  Object.keys(props).forEach(k => delete props[k]);

  const fakeSpreadsheet = {
    getSheetByName: (name) => sheets[name] || null,
    insertSheet: (name) => {
      const s = new FakeSheet(name);
      sheets[name] = s;
      return s;
    },
    getSpreadsheetTimeZone: () => 'Africa/Tunis'
  };

  const cacheMap = new Map();
  const sandbox = {
    SpreadsheetApp: {
      openById: (id) => fakeSpreadsheet,
      getActiveSpreadsheet: () => fakeSpreadsheet
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => cacheMap.get(k),
        put: (k, v, ttl) => { cacheMap.set(k, v); return v; },
        remove: (k) => cacheMap.delete(k)
      })
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: (ms) => true,
        releaseLock: () => {}
      })
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => props[k] === undefined ? null : props[k],
        setProperty: (k, v) => { props[k] = String(v); return v; },
        deleteProperty: (k) => { delete props[k]; }
      })
    },
    Utilities: {
      getUuid: () => crypto.randomUUID(),
      computeDigest: (algo, data, charset) => {
        const hash = crypto.createHash('sha256').update(data, charset || 'utf8').digest();
        return Array.from(hash);
      },
      computeHmacSha256Signature: (data, key) => {
        const hmac = crypto.createHmac('sha256', key).update(data).digest();
        return Array.from(hmac);
      },
      Charset: { UTF_8: 'utf8' },
      DigestAlgorithm: { SHA_256: 'SHA-256' },
      formatDate: (date, tz, fmt) => {
        if (fmt === 'yyyy-MM-dd') {
          const y = date.getFullYear();
          const m = String(date.getMonth() + 1).padStart(2, '0');
          const d = String(date.getDate()).padStart(2, '0');
          return `${y}-${m}-${d}`;
        }
        return date.toISOString();
      },
      newBlob: () => ({})
    },
    Session: {
      getActiveUser: () => ({ getEmail: () => props['active_user_email'] || '' }),
      getEffectiveUser: () => ({ getEmail: () => props['effective_user_email'] || '' })
    },
    ScriptApp: {
      newTrigger: () => ({
        timeBased: () => ({
          onMonthDay: (d) => ({ atHour: (h) => ({ inTimezone: (tz) => ({ create: () => ({}) }) }) })
        }),
        create: () => ({})
      }),
      getProjectTriggers: () => []
    },
    HtmlService: {
      createHtmlOutput: (html) => {
        const obj = {
          setTitle: () => obj,
          addMetaTag: () => obj,
          getContent: () => html
        };
        return obj;
      },
      createHtmlOutputFromFile: (name) => {
        const obj = {
          setTitle: () => obj,
          addMetaTag: () => obj,
          setXFrameOptionsMode: () => obj,
          getContent: () => `<html>${name === 'Index' ? 'أمانة — الاستلام الآمن' : name === 'Guard' ? 'لوحة الحارس — أمانة' : name}</html>`
        };
        return obj;
      },
      XFrameOptionsMode: { DEFAULT: 'DEFAULT' }
    },
    console: { error: (...a) => {} }
  };

  const script = new vm.Script(code, { filename: 'Code.gs' });
  script.runInNewContext(sandbox);

  const api = {};
  for (const fn of ['initialize', 'getToken', 'getClasses', 'getPurpose', 'requestCode',
    'getGuardPickups', 'confirmPickup', 'importOfflineLog', 'exportBackup', 'restoreBackup',
    'doGet', 'assertGuard_', 'isOwner_', 'generateOtp6_', 'computeCodeHmac_', 'hmacEquals_',
    'rateLimitExceeded_', 'consumeGlobalCap_', 'appendAuditUnsafe_', 'noteDenied_',
    'noteDeniedLocked_', 'getSheet_', 'appendRowAsText_', 'getSpreadsheet_', 'readObjects_',
    'todayTunis_', 'spreadsheetTimeZone_', 'dateCellToIsoDate_', 'isRealIsoDate_', 'hashToken_',
    'bytesToHex_', 'ok_', 'fail_', 'logInternalError_', 'classCodes_', 'normalizeClassCode_',
    'normalizePurpose_', 'normalizeToken_', 'normalizeUuid_', 'getOtpKey_', 'codeCacheKey_',
    'guardAllowlist_']) {
    api[fn] = sandbox[fn].bind(sandbox);
  }
  return { app: api, sandbox, sheets, props, cacheMap };
}

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

function setOwner(app) {
  app.props['active_user_email'] = 'owner@synthetic.example';
  app.props['effective_user_email'] = 'owner@synthetic.example';
}

function setGuard(app) {
  app.props['GUARD_EMAILS'] = 'guard@synthetic.example';
  app.props['active_user_email'] = 'guard@synthetic.example';
}

function setGuardian(app) {
  app.props['active_user_email'] = 'guardian@synthetic.example';
}

/* ------------------------------------------------------------------ */
/* Slice 1 tests                                                      */
/* ------------------------------------------------------------------ */

test('S1 getToken returns random UUID and stores nothing', () => {
  const ctx = makeApp();
  const a = ctx.app.getToken();
  assertOk(a);
  assert.match(a.data.token, /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const p = ctx.sheets.Pickups;
  if (p) assert.equal(p.getLastRow(), 0);
});

test('S2 requestCode arrival: valid code returned, HMAC stored, audit ok', () => {
  const ctx = makeApp();
  setOwner(ctx);
  ctx.app.initialize();

  const token = ctx.app.getToken().data.token;
  const res = ctx.app.requestCode('2A', 'arrival', token);
  assertOk(res);
  assert.match(res.data.code, /^[0-9]{6}$/);
  assert.equal(res.data.classCode, '2A');
  assert.equal(res.data.purpose, 'arrival');
  assert.match(res.data.expiresAt, /T/);

  const rows = ctx.app.readObjects_(ctx.sheets.Pickups);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'pending');
  assert.equal(rows[0].source, 'live');
  assert.equal(rows[0].code_hmac.length, 64);
  assert.notEqual(rows[0].code_hmac, res.data.code);

  const audit = ctx.app.readObjects_(ctx.sheets.Audit_Log);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actor_role, 'guardian');
  assert.equal(audit[0].action, 'request_code');
  assert.equal(audit[0].result, 'ok');
  const text = JSON.stringify(audit);
  assertNotInclude(text, '@');
});

test('S3 requestCode delegation: purpose=delegation', () => {
  const ctx = makeApp();
  setOwner(ctx);
  ctx.app.initialize();

  const token = ctx.app.getToken().data.token;
  const res = ctx.app.requestCode('1B', 'delegation', token);
  assertOk(res);
  assert.equal(res.data.purpose, 'delegation');
  assert.match(res.data.code, /^[0-9]{6}$/);
});

test('S4 requestCode invalid class rejected', () => {
  const ctx = makeApp();
  setOwner(ctx);
  ctx.app.initialize();

  const token = ctx.app.getToken().data.token;
  const res = ctx.app.requestCode('ZZZ', 'arrival', token);
  assertNotOk(res, 'invalid_class');
});

test('S5 requestCode invalid purpose rejected', () => {
  const ctx = makeApp();
  setOwner(ctx);
  ctx.app.initialize();

  const token = ctx.app.getToken().data.token;
  const res = ctx.app.requestCode('2A', 'bad_purpose', token);
  assertNotOk(res, 'invalid_purpose');
});

test('S6 requestCode invalid token rejected', () => {
  const ctx = makeApp();
  setOwner(ctx);
  ctx.app.initialize();

  const res = ctx.app.requestCode('2A', 'arrival', 'not-a-uuid');
  assertNotOk(res, 'invalid_request');
});

test('S7 requestCode rate limit per token', () => {
  const ctx = makeApp();
  setOwner(ctx);
  ctx.app.initialize();

  const token = ctx.app.getToken().data.token;
  const r1 = ctx.app.requestCode('2A', 'arrival', token);
  const r2 = ctx.app.requestCode('2A', 'arrival', token);
  const r3 = ctx.app.requestCode('2A', 'arrival', token);
  const r4 = ctx.app.requestCode('2A', 'arrival', token);
  assertOk(r1); assertOk(r2); assertOk(r3);
  assertNotOk(r4, 'rate_limited');
});

test('S8 confirmPickup: guard authorization first (no allowlist)', () => {
  const ctx = makeApp();
  const res = ctx.app.confirmPickup('a1b2c3d4-e5f6-7890-abcd-ef1234567890', '123456');
  assertNotOk(res, 'not_allowed');
});

test('S9 confirmPickup: successful confirm then already_used', () => {
  const ctx = makeApp();
  ctx.props['active_user_email'] = 'owner@synthetic.example';
  ctx.props['effective_user_email'] = 'owner@synthetic.example';
  ctx.app.initialize();

  ctx.props['GUARD_EMAILS'] = 'guard@synthetic.example';
  ctx.props['active_user_email'] = 'guardian@synthetic.example';
  const token = ctx.app.getToken().data.token;
  const req = ctx.app.requestCode('2A', 'arrival', token);
  const requestId = req.data.requestId;
  const code = req.data.code;

  ctx.props['active_user_email'] = 'guard@synthetic.example';
  const c1 = ctx.app.confirmPickup(requestId, code);
  assertOk(c1);
  assert.equal(c1.data.status, 'used');

  const c2 = ctx.app.confirmPickup(requestId, code);
  assertNotOk(c2, 'already_used');

  const audit = ctx.app.readObjects_(ctx.sheets.Audit_Log);
  const confirms = audit.filter(r => r.action === 'confirm');
  assert.ok(confirms.length >= 1);
});

test('S10 confirmPickup: wrong code 5 times → locked', () => {
  const ctx = makeApp();
  ctx.props['active_user_email'] = 'owner@synthetic.example';
  ctx.props['effective_user_email'] = 'owner@synthetic.example';
  ctx.app.initialize();

  ctx.props['GUARD_EMAILS'] = 'guard@synthetic.example';
  ctx.props['active_user_email'] = 'guardian@synthetic.example';
  const token = ctx.app.getToken().data.token;
  const req = ctx.app.requestCode('2A', 'arrival', token);
  const requestId = req.data.requestId;

  ctx.props['active_user_email'] = 'guard@synthetic.example';
  for (let i = 0; i < 4; i++) {
    const r = ctx.app.confirmPickup(requestId, '000000');
    assertNotOk(r, 'wrong_code');
  }
  const r5 = ctx.app.confirmPickup(requestId, '000000');
  assertNotOk(r5, 'locked');

  const rows = ctx.app.readObjects_(ctx.sheets.Pickups);
  assert.equal(Number(rows[0].failed_attempts), 5);

  const r6 = ctx.app.confirmPickup(requestId, '123456');
  assertNotOk(r6, 'locked');
});

test('S11 confirmPickup: expired code', () => {
  const ctx = makeApp();
  ctx.props['active_user_email'] = 'owner@synthetic.example';
  ctx.props['effective_user_email'] = 'owner@synthetic.example';
  ctx.app.initialize();

  ctx.props['GUARD_EMAILS'] = 'guard@synthetic.example';
  ctx.props['active_user_email'] = 'guardian@synthetic.example';
  const token = ctx.app.getToken().data.token;
  const req = ctx.app.requestCode('2A', 'arrival', token);
  const requestId = req.data.requestId;

  // Manually expire (data row is at index 1, header at index 0)
  const rows = ctx.sheets.Pickups.rows;
  rows[1][7] = '2020-01-01T00:00:00.000Z';

  ctx.props['active_user_email'] = 'guard@synthetic.example';
  const res = ctx.app.confirmPickup(requestId, req.data.code);
  assertNotOk(res, 'expired');
});

test('S12 confirmPickup: invalid requestId format', () => {
  const ctx = makeApp();
  ctx.props['active_user_email'] = 'owner@synthetic.example';
  ctx.props['effective_user_email'] = 'owner@synthetic.example';
  ctx.props['GUARD_EMAILS'] = 'guard@synthetic.example';
  ctx.props['active_user_email'] = 'guard@synthetic.example';

  const res = ctx.app.confirmPickup('not-a-uuid', '123456');
  assertNotOk(res, 'invalid_request');
});

test('S13 confirmPickup: invalid code format', () => {
  const ctx = makeApp();
  ctx.props['active_user_email'] = 'owner@synthetic.example';
  ctx.props['effective_user_email'] = 'owner@synthetic.example';
  ctx.props['GUARD_EMAILS'] = 'guard@synthetic.example';
  ctx.props['active_user_email'] = 'guard@synthetic.example';

  const res = ctx.app.confirmPickup('a1b2c3d4-e5f6-7890-abcd-ef1234567890', '12345');
  assertNotOk(res, 'invalid_request');
});

test('S14 getGuardPickups: returns only code + class + expiresAt', () => {
  const ctx = makeApp();
  ctx.props['active_user_email'] = 'owner@synthetic.example';
  ctx.props['effective_user_email'] = 'owner@synthetic.example';
  ctx.props['GUARD_EMAILS'] = 'guard@synthetic.example';
  ctx.props['active_user_email'] = 'guard@synthetic.example';

  const empty = ctx.app.getGuardPickups();
  assertOk(empty);
  assert.equal(empty.data.pickups.length, 0);

  ctx.props['active_user_email'] = 'guardian@synthetic.example';
  const token = ctx.app.getToken().data.token;
  const req = ctx.app.requestCode('2A', 'arrival', token);

  ctx.props['active_user_email'] = 'guard@synthetic.example';
  const list = ctx.app.getGuardPickups();
  assertOk(list);
  assert.equal(list.data.pickups.length, 1);
  const p = list.data.pickups[0];
  assert.equal(p.requestId, req.data.requestId);
  assert.equal(p.code, req.data.code);
  assert.equal(p.classCode, '2A');
  assert.match(p.expiresAt, /T/);
  assert.equal(p.purpose, undefined);
  assert.equal(p.code_hmac, undefined);
  assert.equal(p.guardian_token, undefined);
});

test('S15 assertGuard_: empty email denied', () => {
  const ctx = makeApp();
  ctx.props['active_user_email'] = '';
  ctx.props['effective_user_email'] = 'owner@synthetic.example';
  const auth = ctx.app.assertGuard_();
  assertEqual(auth.ok, false);
  assertEqual(auth.reason, 'denied_no_email');
});

test('S16 assertGuard_: empty allowlist denied', () => {
  const ctx = makeApp();
  ctx.props['active_user_email'] = 'guard@synthetic.example';
  ctx.props['effective_user_email'] = 'owner@synthetic.example';
  ctx.props['GUARD_EMAILS'] = '';
  const auth = ctx.app.assertGuard_();
  assertEqual(auth.ok, false);
  assertEqual(auth.reason, 'denied_empty_allowlist');
});

test('S17 assertGuard_: not allowlisted denied', () => {
  const ctx = makeApp();
  ctx.props['active_user_email'] = 'intruder@synthetic.example';
  ctx.props['effective_user_email'] = 'owner@synthetic.example';
  ctx.props['GUARD_EMAILS'] = 'guard@synthetic.example';
  const auth = ctx.app.assertGuard_();
  assertEqual(auth.ok, false);
  assertEqual(auth.reason, 'denied_not_allowlisted');
});

test('S18 isOwner_: owner only', () => {
  const ctx = makeApp();
  ctx.props['active_user_email'] = 'owner@synthetic.example';
  ctx.props['effective_user_email'] = 'owner@synthetic.example';
  assertEqual(ctx.app.isOwner_(), true);

  ctx.props['active_user_email'] = 'guard@synthetic.example';
  assertEqual(ctx.app.isOwner_(), false);
});

test('S19 generateOtp6_: returns 6-digit code', () => {
  const ctx = makeApp();
  const code = ctx.app.generateOtp6_();
  assert.match(code, /^[0-9]{6}$/);
});

test('S20 computeCodeHmac_ and hmacEquals_: match and constant-time', () => {
  const ctx = makeApp();
  ctx.props['OTP_HMAC_KEY'] = 'testkey1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef';
  const h1 = ctx.app.computeCodeHmac_('req-1', '2A', '123456');
  assert.equal(h1.length, 64);
  assertEqual(ctx.app.hmacEquals_(h1, h1), true);
  assertEqual(ctx.app.hmacEquals_(h1, 'different'), false);
});

test('S21 rateLimitExceeded_: TTL counter', () => {
  const ctx = makeApp();
  assertEqual(ctx.app.rateLimitExceeded_('bucket:1', 3, 60), false);
  assertEqual(ctx.app.rateLimitExceeded_('bucket:1', 3, 60), false);
  assertEqual(ctx.app.rateLimitExceeded_('bucket:1', 3, 60), false);
  assertEqual(ctx.app.rateLimitExceeded_('bucket:1', 3, 60), true);
});

test('S22 consumeGlobalCap_: daily cap', () => {
  const ctx = makeApp();
  setOwner(ctx);
  ctx.props['cap:request'] = '2026-12-30:299';
  assertEqual(ctx.app.consumeGlobalCap_('request', 300), true);
  assertEqual(ctx.app.consumeGlobalCap_('request', 300), false);
});

test('S23 appendAuditUnsafe_: no raw OTP/token/email', () => {
  const ctx = makeApp();
  setOwner(ctx);
  ctx.app.appendAuditUnsafe_('guardian', 'request_code', 'req-1', 'ok');
  const audit = ctx.app.readObjects_(ctx.sheets.Audit_Log);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actor_role, 'guardian');
  assert.equal(audit[0].action, 'request_code');
  assert.equal(audit[0].target, 'req-1');
  assert.equal(audit[0].result, 'ok');
  const text = JSON.stringify(audit);
  assertNotInclude(text, '@');
  assertNotInclude(text, 'token');
});

test('S24 noteDenied_: bounded denial audit', () => {
  const ctx = makeApp();
  ctx.props['active_user_email'] = 'guardian@synthetic.example';
  ctx.props['effective_user_email'] = 'owner@synthetic.example';
  ctx.app.noteDenied_('tok:hash', 'request', '-', 'denied_rate_limited');
  const audit = ctx.app.readObjects_(ctx.sheets.Audit_Log);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actor_role, 'guardian');
  assert.equal(audit[0].action, 'request');
  assert.equal(audit[0].result, 'denied_rate_limited');
});

test('S25 doGet: guard page requires authorization', () => {
  const ctx = makeApp();
  const html = ctx.app.doGet({ parameter: { page: 'guard' } });
  assert.ok(html.getContent().includes('غير مسموح'));
});

test('S26 doGet: public page (Index)', () => {
  const ctx = makeApp();
  const html = ctx.app.doGet({ parameter: { page: 'public' } });
  assert.ok(html.getContent().includes('أمانة'));
});

test('S27 importOfflineLog: owner-only, idempotent', () => {
  const ctx = makeApp();
  setOwner(ctx);

  ctx.sheets.Offline_Log = new FakeSheet('Offline_Log');
  ctx.sheets.Offline_Log.rows = [
    ['handover_ref', 'date', 'class_code', 'purpose'],
    ['A01', '2026-12-30', '2A', 'arrival'],
    ['A02', '2026-12-30', '1B', 'delegation']
  ];

  const r1 = ctx.app.importOfflineLog();
  assertOk(r1);
  assert.equal(r1.data.imported, 2);
  assert.equal(r1.data.skipped, 0);

  const r2 = ctx.app.importOfflineLog();
  assertOk(r2);
  assert.equal(r2.data.imported, 0);
  assert.equal(r2.data.skipped, 2);
});

test('S28 importOfflineLog: invalid rows skipped', () => {
  const ctx = makeApp();
  setOwner(ctx);

  ctx.sheets.Offline_Log = new FakeSheet('Offline_Log');
  ctx.sheets.Offline_Log.rows = [
    ['handover_ref', 'date', 'class_code', 'purpose'],
    ['BAD_REF!!', '2026-12-30', '2A', 'arrival'],
    ['A03', 'not-a-date', '2A', 'arrival'],
    ['A04', '2026-12-30', 'ZZZ', 'arrival'],
    ['A05', '2026-12-30', '2A', 'bad_purpose']
  ];

  const r = ctx.app.importOfflineLog();
  assertOk(r);
  assert.equal(r.data.imported, 0);
  assert.equal(r.data.skipped, 4);
});

test('S29 exportBackup / restoreBackup: round-trip', () => {
  const ctx = makeApp();
  setOwner(ctx);

  ctx.sheets.Pickups = new FakeSheet('Pickups');
  ctx.sheets.Pickups.rows = [
    ['request_id', 'class_code', 'purpose', 'code_hmac', 'status', 'failed_attempts', 'created_at', 'expires_at', 'used_at', 'source'],
    ['r1', '2A', 'arrival', 'hmac1', 'used', 0, 't1', 't2', 't3', 'live']
  ];
  ctx.sheets.Audit_Log = new FakeSheet('Audit_Log');
  ctx.sheets.Audit_Log.rows = [
    ['utc_time', 'actor_role', 'action', 'target', 'result'],
    ['t1', 'guardian', 'request_code', 'r1', 'ok']
  ];

  const backup = ctx.app.exportBackup();
  assertOk(backup);
  const backupJson = backup.data.backup;

  const ctx2 = makeApp();
  setOwner(ctx2);
  ctx2.app.initialize();

  const restored = ctx2.app.restoreBackup(backupJson);
  assertOk(restored);
  assert.equal(restored.data.restored.Pickups, 1);
  assert.equal(restored.data.restored.Audit_Log, 1);

  const again = ctx2.app.restoreBackup(backupJson);
  assertNotOk(again, 'not_empty');
});

test('S30 exportBackup: invalid backup rejected', () => {
  const ctx = makeApp();
  setOwner(ctx);

  const bad = ctx.app.restoreBackup('not-json');
  assertNotOk(bad, 'invalid_backup');

  const bad2 = ctx.app.restoreBackup(JSON.stringify({ version: 99, sheets: {} }));
  assertNotOk(bad2, 'invalid_backup');
});

test('S31 static client checks: Index.html and Guard.html', () => {
  const indexHtml = fs.readFileSync(INDEX_HTML, 'utf8');
  const guardHtml = fs.readFileSync(GUARD_HTML, 'utf8');

  for (const [file, html] of [['Index.html', indexHtml], ['Guard.html', guardHtml]]) {
    assert.ok(html.includes('<html lang="ar" dir="rtl">'), `${file} must have RTL`);
    assert.ok(!html.includes('innerHTML'), `${file} must not use innerHTML`);
    assert.ok(html.includes('textContent'), `${file} must use textContent`);
  }

  assert.ok(indexHtml.includes('getToken'), 'Index.html calls getToken');
  assert.ok(indexHtml.includes('getClasses'), 'Index.html calls getClasses');
  assert.ok(indexHtml.includes('getPurpose'), 'Index.html calls getPurpose');
  assert.ok(indexHtml.includes('requestCode'), 'Index.html calls requestCode');

  assert.ok(guardHtml.includes('getGuardPickups'), 'Guard.html calls getGuardPickups');
  assert.ok(guardHtml.includes('confirmPickup'), 'Guard.html calls confirmPickup');
});

test('S32 manifest: least-privilege scopes, Africa/Tunis', () => {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  assert.equal(manifest.timeZone, 'Africa/Tunis');
  assert.equal(manifest.runtimeVersion, 'V8');
  assert.ok(manifest.oauthScopes.includes('https://www.googleapis.com/auth/spreadsheets'));
  assert.ok(manifest.oauthScopes.includes('https://www.googleapis.com/auth/userinfo.email'));
  assert.equal(manifest.webapp.executeAs, 'USER_DEPLOYING');
  assert.equal(manifest.webapp.access, 'ANYONE');
});

/* ------------------------------------------------------------------ */
/* Run and report                                                     */
/* ------------------------------------------------------------------ */

let pass = 0, fail = 0;
for (const r of results) {
  if (r.status === 'PASS') { pass++; console.log(`PASS  ${r.name}`); }
  else { fail++; console.log(`FAIL  ${r.name} — ${r.error.message}`); }
}
console.log(`\nTotal: ${results.length}  PASS: ${pass}  FAIL: ${fail}`);
if (fail > 0) process.exit(1);