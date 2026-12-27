import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { signRawSession } from './helpers/signed-session.mjs';
import { mockServiceAccount } from './helpers/mock-service-account.mjs';

process.env.FINKAS_SESSION_SECRET = 'test-session-secret-value-long-enough-1234567890';

import handler from '../api/data.ts';
import { ROLES, signSession, GROUP_SESSION_TTL, checkReadRateLimit } from '../api/_session.ts';

const GID_A = 'GRP-TESTA';
const GID_B = 'GRP-TESTB';

const mockRes = () => {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k] = v; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
  return res;
};

test('data gateway rejects non-POST requests with 405', async () => {
  const res = mockRes();
  await handler({ method: 'GET' }, res);
  assert.equal(res.statusCode, 405);
  assert.equal(res.body.status, false);
});

test('data gateway rejects missing action with 400', async () => {
  const res = mockRes();
  await handler({ method: 'POST', body: {} }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.message, 'Aksi wajib diisi.');
});

test('data gateway rejects invalid group ID with 400', async () => {
  const res = mockRes();
  await handler({ method: 'POST', body: { action: 'read', groupId: '??invalid??' } }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.message, 'ID grup tidak valid.');
});

test('data gateway rejects unauthenticated request with 401', async () => {
  const res = mockRes();
  await handler({ method: 'POST', body: { action: 'read', groupId: GID_A } }, res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.status, false);
});

test('data gateway rejects member trying to write with 403', async () => {
  const memberToken = signSession({ role: ROLES.MEMBER, gid: GID_A }, GROUP_SESSION_TTL);
  const res = mockRes();
  await handler({
    method: 'POST',
    body: {
      action: 'tambahTransaksi',
      groupId: GID_A,
      sessionToken: memberToken,
      dataForm: { nominal: 10000 }
    }
  }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.message, 'Hanya admin grup yang dapat mengubah data ini.');
});

test('data gateway rejects group admin writing to a different group with 403', async () => {
  const adminAToken = signSession({ role: ROLES.GROUP_ADMIN, gid: GID_A }, GROUP_SESSION_TTL);
  const res = mockRes();
  await handler({
    method: 'POST',
    body: {
      action: 'tambahTransaksi',
      groupId: GID_B, // target is GID_B while admin is for GID_A
      sessionToken: adminAToken,
      dataForm: { nominal: 10000 }
    }
  }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.message, 'Hanya admin grup yang dapat mengubah data ini.');
});

test('data gateway rejects member reading another group audit log with 403', async () => {
  const memberToken = signSession({ role: ROLES.MEMBER, gid: GID_A }, GROUP_SESSION_TTL);
  const res = mockRes();
  await handler({
    method: 'POST',
    body: {
      action: 'audit',
      groupId: GID_B,
      sessionToken: memberToken
    }
  }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.message, 'Tidak memiliki akses ke grup ini.');
});

test('data gateway rejects group admin reading another group audit log with 403', async () => {
  const adminToken = signSession({ role: ROLES.GROUP_ADMIN, gid: GID_A }, GROUP_SESSION_TTL);
  const res = mockRes();
  await handler({
    method: 'POST',
    body: {
      action: 'audit',
      groupId: GID_B,
      sessionToken: adminToken
    }
  }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.message, 'Tidak memiliki akses ke grup ini.');
});

test('data gateway rejects unknown action with 400', async () => {
  const adminToken = signSession({ role: ROLES.GROUP_ADMIN, gid: GID_A }, GROUP_SESSION_TTL);
  const res = mockRes();
  await handler({
    method: 'POST',
    body: {
      action: 'nonExistentAction',
      groupId: GID_A,
      sessionToken: adminToken
    }
  }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.message, 'Aksi tidak dikenal.');
});

test('data gateway allows a member to call checkUpdate on its own group', async () => {
  const memberToken = signSession({ role: ROLES.MEMBER, gid: GID_A }, GROUP_SESSION_TTL);
  const res = mockRes();
  await handler({
    method: 'POST',
    body: {
      action: 'checkUpdate',
      groupId: GID_A,
      sessionToken: memberToken,
      since: '2026-01-01T00:00:00.000Z'
    }
  }, res);
  assert.equal(res.statusCode, 200);
});

test('data gateway rejects checkUpdate from a member of a different group with 403', async () => {
  const memberToken = signSession({ role: ROLES.MEMBER, gid: GID_A }, GROUP_SESSION_TTL);
  const res = mockRes();
  await handler({
    method: 'POST',
    body: {
      action: 'checkUpdate',
      groupId: GID_B,
      sessionToken: memberToken,
      since: '2026-01-01T00:00:00.000Z'
    }
  }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.message, 'Tidak memiliki akses ke grup ini.');
});

/* ── Read rate limiting (cost guard) ─────────────────────────────── */

test('checkReadRateLimit blocks once the per-window cap is exceeded', () => {
  const key = `test-read:${Math.random()}`;
  // 3 requests allowed, the 4th is limited.
  assert.equal(checkReadRateLimit(key, 3, 60_000).limited, false);
  assert.equal(checkReadRateLimit(key, 3, 60_000).limited, false);
  assert.equal(checkReadRateLimit(key, 3, 60_000).limited, false);
  const fourth = checkReadRateLimit(key, 3, 60_000);
  assert.equal(fourth.limited, true);
  assert.ok(fourth.retryAfterSec > 0);
});

test('checkReadRateLimit starts a fresh window after it elapses', () => {
  const key = `test-read-window:${Math.random()}`;
  // A zero-length window means each call opens a new window → never limited.
  assert.equal(checkReadRateLimit(key, 1, 0).limited, false);
  assert.equal(checkReadRateLimit(key, 1, 0).limited, false);
});

/* ── Superadmin revocation on the data gateway ───────────────────── */

// The whitelist lives in Firestore. Stubbing that one document makes the
// revocation decision deterministic without touching a real database.
const SA_WHITELIST = ['owner@example.com'];
const oauthResponse = mockServiceAccount();
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  const target = String(url);
  if (target.startsWith('https://oauth2.googleapis.com/')) return oauthResponse();
  if (target.includes('/documents/settings/app_config')) {
    return new Response(JSON.stringify({
      fields: {
        superadmin_emails: {
          arrayValue: { values: SA_WHITELIST.map((email) => ({ stringValue: email })) }
        }
      }
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  const path = new URL(target).pathname.split('/documents/')[1];
  const method = opts?.method || 'GET';
  if (method === 'PATCH' && (path === `groups/${GID_A}` || path.includes('/audit_log/'))) {
    return Response.json({});
  }
  if (method === 'GET' && path === `groups/${GID_A}`) {
    return Response.json({ fields: { nama: { stringValue: 'Grup Test A' }, groupId: { stringValue: GID_A } } });
  }
  if (method === 'GET' && path?.startsWith('_revoked_sessions/')) {
    return Response.json({}, { status: 404 });
  }
  if (method === 'GET' && path === 'groups/GRP-GHOST') return Response.json({}, { status: 404 });
  if (method === 'GET' && path === 'groups/GRP-REVOKED') {
    return Response.json({ fields: { revokedAfter: { integerValue: String(Math.floor(Date.now() / 1000) + 60) } } });
  }
  if (method === 'GET' && path === 'groups/GRP-MISMATCH') {
    return Response.json({ fields: { groupId: { stringValue: 'GRP-OTHER' } } });
  }
  if (method === 'GET' && path === `groups/${GID_A}/audit_log`) {
    return new Response(JSON.stringify({
      documents: [{
        fields: {
          Timestamp: { stringValue: '2026-11-20T10:00:00.000Z' },
          Aksi: { stringValue: 'LOGIN_ADMIN' },
          Detail: { stringValue: 'Uji akses superadmin' }
        }
      }]
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  throw new Error(`Unexpected request: ${method} ${path}`);
};
after(() => { globalThis.fetch = realFetch; });

test('data gateway rejects a revoked superadmin writing to a group', async () => {
  const token = signSession(
    { role: ROLES.SUPERADMIN, email: 'revoked@example.com' },
    GROUP_SESSION_TTL
  );
  const res = mockRes();
  await handler({
    method: 'POST',
    body: {
      action: 'catatAktivitas',
      groupId: GID_A,
      sessionToken: token,
      aksi: 'LOGOUT_ADMIN',
      detail: 'uji'
    }
  }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.status, false);
});

test('data gateway rejects a revoked superadmin reading a group', async () => {
  const token = signSession(
    { role: ROLES.SUPERADMIN, email: 'revoked@example.com' },
    GROUP_SESSION_TTL
  );
  const res = mockRes();
  await handler({
    method: 'POST',
    body: { action: 'checkUpdate', groupId: GID_A, sessionToken: token }
  }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.status, false);
});

test('data gateway lets a whitelisted superadmin write to a group', async () => {
  const token = signSession(
    { role: ROLES.SUPERADMIN, email: SA_WHITELIST[0] },
    GROUP_SESSION_TTL
  );
  const res = mockRes();
  await handler({
    method: 'POST',
    body: {
      action: 'catatAktivitas',
      groupId: GID_A,
      sessionToken: token,
      aksi: 'LOGOUT_ADMIN',
      detail: 'uji'
    }
  }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.status, true);
});

test('data gateway rejects a revoked superadmin reading audit log with 403', async () => {
  const token = signSession(
    { role: ROLES.SUPERADMIN, email: 'revoked@example.com' },
    GROUP_SESSION_TTL
  );
  const res = mockRes();
  await handler({
    method: 'POST',
    body: { action: 'audit', groupId: GID_A, sessionToken: token }
  }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.status, false);
  assert.equal(res.body.message, 'Tidak memiliki akses ke grup ini.');
});

test('data gateway allows a whitelisted superadmin reading audit log', async () => {
  const token = signSession(
    { role: ROLES.SUPERADMIN, email: SA_WHITELIST[0] },
    GROUP_SESSION_TTL
  );
  const res = mockRes();
  await handler({
    method: 'POST',
    body: { action: 'audit', groupId: GID_A, sessionToken: token }
  }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.status, true);
  assert.equal(res.body.data.level, 'superadmin');
  assert.equal(Array.isArray(res.body.data?.log), true);
  assert.equal(res.body.data.log.length, 1);
  assert.equal(res.body.data.hasMore, false);
  assert.equal(res.body.data.nextBefore, '');
});

test('3-level audit RBAC filters actions and redacts actor identities per role', async (t) => {
  const entries = [
    { ID_Log: 'L1', groupId: GID_A, Timestamp: '2026-11-20T12:00:00.000Z', Aksi: 'TAMBAH_TRANSAKSI', Detail: 'Masuk Rp50.000', Actor: 'Admin Grup', ActorRole: 'group_admin', TargetId: 'TRX-1' },
    { ID_Log: 'L2', groupId: GID_A, Timestamp: '2026-11-20T11:50:00.000Z', Aksi: 'UBAH_NOMINAL_KAS', Detail: 'Rp25.000/bulan', Actor: 'owner@example.com', ActorRole: 'superadmin' },
    { ID_Log: 'L3', groupId: GID_A, Timestamp: '2026-11-20T11:40:00.000Z', Aksi: 'TAMBAH_ANGGOTA', Detail: 'Budi', Actor: 'admin@grup.example', ActorRole: 'group_admin', TargetId: 'ANG-1' },
    { ID_Log: 'L4', groupId: GID_A, Timestamp: '2026-11-20T11:30:00.000Z', Aksi: 'BACKUP_DATABASE', Detail: 'Snapshot diekspor', Actor: 'owner@example.com', ActorRole: 'superadmin' },
    { ID_Log: 'L5', groupId: GID_A, Timestamp: '2026-11-20T11:20:00.000Z', Aksi: 'LOGIN_GAGAL', Detail: 'Gagal dari 203.0.113.5', Actor: 'Sistem', ActorRole: 'system' },
    { ID_Log: 'L6', groupId: GID_A, Timestamp: '2026-11-20T11:10:00.000Z', Aksi: 'PIN_SALAH', Detail: 'Percobaan gagal dari 203.0.113.9', Actor: 'Sistem', ActorRole: 'system' },
    { ID_Log: 'L7', groupId: GID_A, Timestamp: '2026-11-20T11:00:00.000Z', Aksi: 'UBAH_PIN', Detail: 'PIN grup diperbarui', Actor: 'owner@example.com', ActorRole: 'superadmin' },
    { ID_Log: 'L8', groupId: GID_A, Timestamp: '2026-11-20T10:50:00.000Z', Aksi: 'UBAH_KREDENSIAL_ADMIN', Detail: 'admin@grup.example', Actor: 'owner@example.com', ActorRole: 'superadmin' }
  ];
  const encodeEntry = (e) => ({
    fields: Object.fromEntries(Object.entries(e).map(([k, v]) => [k, { stringValue: v }]))
  });
  const prevFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const path = new URL(String(url)).pathname.split('/documents/')[1];
    if (path === `groups/${GID_A}/audit_log`) {
      return Response.json({ documents: entries.map(encodeEntry) });
    }
    return prevFetch(url, opts);
  });

  // 1. Member: only financial/kas-rule actions, Actor masked to 'Pengurus', zero emails/IPs
  const memberToken = signSession({ role: ROLES.MEMBER, gid: GID_A }, GROUP_SESSION_TTL);
  const memberRes = mockRes();
  await handler({
    method: 'POST',
    headers: { 'x-forwarded-for': '198.51.100.51' },
    body: { action: 'audit', groupId: GID_A, sessionToken: memberToken }
  }, memberRes);
  assert.equal(memberRes.statusCode, 200);
  assert.equal(memberRes.body.data.level, 'member');
  assert.deepEqual(memberRes.body.data.log.map((e) => e.Aksi), ['TAMBAH_TRANSAKSI', 'UBAH_NOMINAL_KAS']);
  for (const e of memberRes.body.data.log) {
    assert.equal(e.Actor, 'Pengurus');
    assert.equal(e.ActorRole, '');
  }
  assert.equal(memberRes.body.data.log[0].TargetId, 'TRX-1');

  // 2. Group Admin: financial + master + backup, NO security/auth, superadmin email masked
  const adminToken = signSession({ role: ROLES.GROUP_ADMIN, gid: GID_A }, GROUP_SESSION_TTL);
  const adminRes = mockRes();
  await handler({
    method: 'POST',
    headers: { 'x-forwarded-for': '198.51.100.52' },
    body: { action: 'audit', groupId: GID_A, sessionToken: adminToken }
  }, adminRes);
  assert.equal(adminRes.statusCode, 200);
  assert.equal(adminRes.body.data.level, 'group_admin');
  assert.deepEqual(adminRes.body.data.log.map((e) => e.Aksi), [
    'TAMBAH_TRANSAKSI',
    'UBAH_NOMINAL_KAS',
    'TAMBAH_ANGGOTA',
    'BACKUP_DATABASE'
  ]);
  assert.equal(adminRes.body.data.log[0].Actor, 'Admin Grup');
  assert.equal(adminRes.body.data.log[1].Actor, 'Super Admin');
  assert.equal(adminRes.body.data.log[3].Actor, 'Super Admin');
  assert.ok(!JSON.stringify(adminRes.body.data.log).includes('@'));

  // 3. Super Admin: sees all entries including security & raw email actor
  const saToken = signSession({ role: ROLES.SUPERADMIN, email: SA_WHITELIST[0] }, GROUP_SESSION_TTL);
  const saRes = mockRes();
  await handler({
    method: 'POST',
    headers: { 'x-forwarded-for': '198.51.100.53' },
    body: { action: 'audit', groupId: GID_A, sessionToken: saToken }
  }, saRes);
  assert.equal(saRes.statusCode, 200);
  assert.equal(saRes.body.data.level, 'superadmin');
  assert.equal(saRes.body.data.log.length, entries.length);
  assert.equal(saRes.body.data.log[1].Actor, 'owner@example.com');

  // 4. Cursor pagination: limit & before return non-overlapping pages
  const page1 = mockRes();
  await handler({
    method: 'POST',
    headers: { 'x-forwarded-for': '198.51.100.54' },
    body: { action: 'audit', groupId: GID_A, sessionToken: saToken, limit: 3 }
  }, page1);
  assert.equal(page1.statusCode, 200);
  assert.deepEqual(page1.body.data.log.map((e) => e.ID_Log), ['L1', 'L2', 'L3']);
  assert.equal(page1.body.data.hasMore, true);
  assert.equal(page1.body.data.nextBefore, '2026-11-20T11:40:00.000Z|L3');

  const page2 = mockRes();
  await handler({
    method: 'POST',
    headers: { 'x-forwarded-for': '198.51.100.55' },
    body: { action: 'audit', groupId: GID_A, sessionToken: saToken, limit: 3, before: page1.body.data.nextBefore }
  }, page2);
  assert.equal(page2.statusCode, 200);
  assert.deepEqual(page2.body.data.log.map((e) => e.ID_Log), ['L4', 'L5', 'L6']);
  assert.equal(page2.body.data.hasMore, true);

  const page3 = mockRes();
  await handler({
    method: 'POST',
    headers: { 'x-forwarded-for': '198.51.100.56' },
    body: { action: 'audit', groupId: GID_A, sessionToken: saToken, limit: 3, before: page2.body.data.nextBefore }
  }, page3);
  assert.equal(page3.statusCode, 200);
  assert.deepEqual(page3.body.data.log.map((e) => e.ID_Log), ['L7', 'L8']);
  assert.equal(page3.body.data.hasMore, false);
  assert.equal(page3.body.data.nextBefore, '');
});

test('whitelisted superadmins cannot read or write a missing or mismatched group', async () => {
  const sessionToken = signSession({ role: ROLES.SUPERADMIN, email: SA_WHITELIST[0] }, GROUP_SESSION_TTL);
  for (const [groupId, expected] of [['GRP-GHOST', 404], ['GRP-MISMATCH', 401]]) {
    for (const action of ['read', 'audit', 'checkUpdate', 'catatAktivitas']) {
      const res = mockRes();
      await handler({ method: 'POST', body: { groupId, sessionToken, action, aksi: 'LOGOUT_ADMIN' } }, res);
      assert.equal(res.statusCode, expected, action);
    }
  }
});

test('revocation rejects stale and undated group sessions for reads and writes', async () => {
  const groupId = 'GRP-REVOKED';
  for (const iat of [Math.floor(Date.now() / 1000), undefined]) {
    const sessionToken = signRawSession(JSON.stringify({ role: ROLES.GROUP_ADMIN, gid: groupId, exp: 9999999999, iat }));
    for (const action of ['checkUpdate', 'catatAktivitas']) {
      const res = mockRes();
      await handler({ method: 'POST', body: { action, groupId, sessionToken } }, res);
      assert.equal(res.statusCode, 401);
    }
  }
});

test('read action strips Nomor_WA and operationId for MEMBER and retains them for GROUP_ADMIN (SEC-19)', async (t) => {
  const prevFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const path = new URL(String(url)).pathname.split('/documents/')[1];
    if (path === `groups/${GID_A}/anggota`) {
      return Response.json({
        documents: [{
          name: `projects/p/databases/(default)/documents/groups/${GID_A}/anggota/ANG-1`,
          fields: {
            ID_Anggota: { stringValue: 'ANG-1' },
            Nama_Anggota: { stringValue: 'Budi' },
            Nomor_WA: { stringValue: '6281234567890' },
            Status_Aktif: { stringValue: 'Aktif' }
          }
        }]
      });
    }
    if (path === `groups/${GID_A}/kategori`) return Response.json({ documents: [] });
    if (path === `groups/${GID_A}/transaksi`) {
      return Response.json({
        documents: [{
          name: `projects/p/databases/(default)/documents/groups/${GID_A}/transaksi/TRX-1`,
          fields: {
            ID_Transaksi: { stringValue: 'TRX-1' },
            Nominal: { integerValue: '10000' },
            operationId: { stringValue: 'OP-SECRET-ID' }
          }
        }]
      });
    }
    if (path === `groups/${GID_A}/settings/app_config`) return Response.json({}, { status: 404 });
    return prevFetch(url, opts);
  });

  const memberToken = signSession({ role: ROLES.MEMBER, gid: GID_A }, GROUP_SESSION_TTL);
  const memberRes = mockRes();
  await handler({ method: 'POST', headers: { 'x-forwarded-for': '198.51.100.10' }, body: { action: 'read', groupId: GID_A, sessionToken: memberToken } }, memberRes);
  assert.equal(memberRes.statusCode, 200);
  assert.equal(memberRes.body.data.anggota[0].Nama_Anggota, 'Budi');
  assert.equal('Nomor_WA' in memberRes.body.data.anggota[0], false);
  assert.equal('operationId' in memberRes.body.data.transaksi[0], false);

  const adminToken = signSession({ role: ROLES.GROUP_ADMIN, gid: GID_A }, GROUP_SESSION_TTL);
  const adminRes = mockRes();
  await handler({ method: 'POST', headers: { 'x-forwarded-for': '198.51.100.11' }, body: { action: 'read', groupId: GID_A, sessionToken: adminToken } }, adminRes);
  assert.equal(adminRes.statusCode, 200);
  assert.equal(adminRes.body.data.anggota[0].Nomor_WA, '6281234567890');
  assert.equal(adminRes.body.data.transaksi[0].operationId, 'OP-SECRET-ID');
});

test('data gateway rejects prototype action names and non-string action/groupId with 400 (SEC-22)', async () => {
  const adminToken = signSession({ role: ROLES.GROUP_ADMIN, gid: GID_A }, GROUP_SESSION_TTL);
  for (const action of ['toString', 'constructor', 'valueOf', '__proto__']) {
    const res = mockRes();
    await handler({ method: 'POST', body: { action, groupId: GID_A, sessionToken: adminToken } }, res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.message, 'Aksi tidak dikenal.');
  }

  const nullProtoAction = Object.assign(Object.create(null), { bad: 1 });
  const nonStrActionRes = mockRes();
  await handler({ method: 'POST', body: { action: nullProtoAction, groupId: GID_A, sessionToken: adminToken } }, nonStrActionRes);
  assert.equal(nonStrActionRes.statusCode, 400);

  const nonStrGidRes = mockRes();
  await handler({ method: 'POST', body: { action: 'read', groupId: nullProtoAction, sessionToken: adminToken } }, nonStrGidRes);
  assert.equal(nonStrGidRes.statusCode, 400);
});

test('data gateway allows superadmin audit on utama even when groups/utama root doc is absent (SEC-45)', async (t) => {
  const prevFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const path = new URL(String(url)).pathname.split('/documents/')[1];
    if (path === 'groups/utama') return Response.json({}, { status: 404 });
    if (path === 'groups/utama/audit_log') {
      return Response.json({
        documents: [{ fields: { Timestamp: { stringValue: '2026-11-20T10:00:00.000Z' }, Aksi: { stringValue: 'LOGIN_SUPERADMIN_GOOGLE' }, Detail: { stringValue: 'ok' }, groupId: { stringValue: 'utama' } } }]
      });
    }
    return prevFetch(url, opts);
  });

  const token = signSession({ role: ROLES.SUPERADMIN, email: SA_WHITELIST[0] }, GROUP_SESSION_TTL);
  const res = mockRes();
  await handler({ method: 'POST', headers: { 'x-forwarded-for': '198.51.100.12' }, body: { action: 'audit', groupId: 'utama', sessionToken: token } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.log.length, 1);
  assert.equal(res.body.data.log[0].Aksi, 'LOGIN_SUPERADMIN_GOOGLE');
});

test('data gateway returns 503 during active restoreInProgress, exempts checkUpdate/restoreSnapshot, and auto-recovers stale TTL', async (t) => {
  let restoreFields = {
    restoreInProgress: { booleanValue: true },
    restoreInProgressAt: { integerValue: String(Date.now()) }
  };
  const prevFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const path = new URL(String(url)).pathname.split('/documents/')[1];
    const method = opts?.method || 'GET';
    if (method === 'GET' && path === `groups/${GID_A}`) {
      return Response.json({
        fields: {
          nama: { stringValue: 'Grup Test A' },
          groupId: { stringValue: GID_A },
          ...restoreFields
        }
      });
    }
    if (method === 'GET' && (path === `groups/${GID_A}/anggota` || path === `groups/${GID_A}/kategori` || path === `groups/${GID_A}/transaksi`)) {
      return Response.json({ documents: [] });
    }
    if (method === 'GET' && path === `groups/${GID_A}/settings/app_config`) {
      return Response.json({}, { status: 404 });
    }
    return prevFetch(url, opts);
  });

  const adminToken = signSession({ role: ROLES.GROUP_ADMIN, gid: GID_A }, GROUP_SESSION_TTL);

  // Fresh restoreInProgress blocks read and write with 503
  const readRes = mockRes();
  await handler({ method: 'POST', headers: { 'x-forwarded-for': '198.51.100.20' }, body: { action: 'read', groupId: GID_A, sessionToken: adminToken } }, readRes);
  assert.equal(readRes.statusCode, 503);
  assert.match(readRes.body.message, /Pemulihan snapshot/i);

  const writeRes = mockRes();
  await handler({ method: 'POST', headers: { 'x-forwarded-for': '198.51.100.21' }, body: { action: 'catatAktivitas', groupId: GID_A, sessionToken: adminToken, aksi: 'LOGOUT_ADMIN' } }, writeRes);
  assert.equal(writeRes.statusCode, 503);
  assert.match(writeRes.body.message, /Pemulihan snapshot/i);

  // checkUpdate is exempt from 503
  const checkRes = mockRes();
  await handler({ method: 'POST', headers: { 'x-forwarded-for': '198.51.100.22' }, body: { action: 'checkUpdate', groupId: GID_A, sessionToken: adminToken } }, checkRes);
  assert.equal(checkRes.statusCode, 200);
  assert.equal(checkRes.body.status, true);

  // restoreSnapshot is exempt from 503 (fails validation with 400 rather than 503)
  const restoreRes = mockRes();
  await handler({ method: 'POST', headers: { 'x-forwarded-for': '198.51.100.23' }, body: { action: 'restoreSnapshot', groupId: GID_A, sessionToken: adminToken, snapshot: null } }, restoreRes);
  assert.equal(restoreRes.statusCode, 400);

  // Stale restoreInProgressAt (> 5 minutes ago) auto-recovers
  restoreFields = {
    restoreInProgress: { booleanValue: true },
    restoreInProgressAt: { integerValue: String(Date.now() - (5 * 60_000 + 1000)) }
  };
  const recoveredRead = mockRes();
  await handler({ method: 'POST', headers: { 'x-forwarded-for': '198.51.100.24' }, body: { action: 'read', groupId: GID_A, sessionToken: adminToken } }, recoveredRead);
  assert.equal(recoveredRead.statusCode, 200);
  assert.equal(recoveredRead.body.status, true);
});

test('audit pagination handles same-millisecond tie-breakers, 10-page cost cap continuation, and PII scrubbing', async (t) => {
  const { readAuditLogPage } = await import('../api/_group-read.ts');
  const prevFetch = globalThis.fetch;

  // 1) Same-millisecond entries + PII scrubbing for member vs superadmin
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    documents: [
      {
        fields: {
          ID_Log: { stringValue: 'LOG-C' },
          groupId: { stringValue: GID_A },
          Timestamp: { stringValue: '2026-12-27T08:00:00.000Z' },
          Aksi: { stringValue: 'TAMBAH_TRANSAKSI' },
          Detail: { stringValue: 'Masuk Rp20.000 (transfer 081234567890 dari budi@example.com via 10.0.0.1)' },
          Actor: { stringValue: 'boss@example.com' },
          ActorRole: { stringValue: 'superadmin' }
        }
      },
      {
        fields: {
          ID_Log: { stringValue: 'LOG-B' },
          groupId: { stringValue: GID_A },
          Timestamp: { stringValue: '2026-12-27T08:00:00.000Z' },
          Aksi: { stringValue: 'EDIT_TRANSAKSI' },
          Detail: { stringValue: 'Nominal: Rp20.000 → Rp25.000 (ID: TRX-1)' },
          Actor: { stringValue: 'Admin Grup' },
          ActorRole: { stringValue: 'group_admin' }
        }
      },
      {
        fields: {
          ID_Log: { stringValue: 'LOG-A' },
          groupId: { stringValue: GID_A },
          Timestamp: { stringValue: '2026-12-27T08:00:00.000Z' },
          Aksi: { stringValue: 'HAPUS_TRANSAKSI' },
          Detail: { stringValue: 'Keluar Rp10.000 · Spidol (ID: TRX-2)' }
        }
      }
    ]
  }));

  const p1 = await readAuditLogPage(GID_A, {}, { limit: 2, level: 'member' });
  assert.deepEqual(p1.entries.map((e) => e.ID_Log), ['LOG-C', 'LOG-B']);
  assert.equal(p1.hasMore, true);
  assert.equal(p1.nextBefore, '2026-12-27T08:00:00.000Z|LOG-B');
  // PII scrubbed for member, financial text preserved
  assert.doesNotMatch(p1.entries[0].Detail, /081234567890|budi@example\.com|10\.0\.0\.1/);
  assert.match(p1.entries[0].Detail, /Rp20\.000/);
  assert.equal(p1.entries[0].Actor, 'Pengurus');

  // Page 2 using composite cursor must NOT drop same-ms LOG-A
  const p2 = await readAuditLogPage(GID_A, {}, { limit: 2, before: p1.nextBefore, level: 'member' });
  assert.deepEqual(p2.entries.map((e) => e.ID_Log), ['LOG-A']);
  assert.equal(p2.hasMore, false);

  // Superadmin still sees raw Detail intact
  const sa = await readAuditLogPage(GID_A, {}, { limit: 1, level: 'superadmin' });
  assert.match(sa.entries[0].Detail, /081234567890/);
  assert.match(sa.entries[0].Detail, /budi@example\.com/);

  // 2) 10-page cap with remaining nextPageToken reports hasMore=true and continuation cursor
  let pageCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    pageCalls += 1;
    const sec = String(60 - pageCalls).padStart(2, '0');
    return Response.json({
      documents: [
        {
          fields: {
            ID_Log: { stringValue: `LOG-SEC-${pageCalls}` },
            groupId: { stringValue: GID_A },
            Timestamp: { stringValue: `2026-12-27T07:00:${sec}.000Z` },
            Aksi: { stringValue: 'LOGIN_GAGAL' },
            Detail: { stringValue: 'security event hidden from member' }
          }
        }
      ],
      nextPageToken: `tok-${pageCalls + 1}`
    });
  });

  const capped = await readAuditLogPage(GID_A, {}, { limit: 10, level: 'member' });
  assert.equal(pageCalls, 10);
  assert.equal(capped.entries.length, 0);
  assert.equal(capped.hasMore, true);
  assert.equal(capped.nextBefore, '2026-12-27T07:00:50.000Z|LOG-SEC-10');

  globalThis.fetch = prevFetch;
});

test('hapusAuditLog and bersihkanAuditLog are strictly Super Admin only and BERSIHKAN_AUDIT is visible to all roles', async (t) => {
  const memberToken = signSession({ role: ROLES.MEMBER, gid: GID_A }, GROUP_SESSION_TTL);
  const adminToken = signSession({ role: ROLES.GROUP_ADMIN, gid: GID_A }, GROUP_SESSION_TTL);
  const revokedSaToken = signSession({ role: ROLES.SUPERADMIN, email: 'revoked@example.com' }, GROUP_SESSION_TTL);
  const saToken = signSession({ role: ROLES.SUPERADMIN, email: SA_WHITELIST[0] }, GROUP_SESSION_TTL);

  // 1. member, group_admin, and revoked superadmin are ALL rejected with 403
  for (const [label, token] of [
    ['member', memberToken],
    ['group_admin', adminToken],
    ['revoked superadmin', revokedSaToken]
  ]) {
    for (const action of ['hapusAuditLog', 'bersihkanAuditLog']) {
      const res = mockRes();
      await handler({
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.100.70' },
        body: {
          action,
          groupId: GID_A,
          sessionToken: token,
          ...(action === 'hapusAuditLog' ? { idLog: 'LOG-1' } : { mode: 'all' })
        }
      }, res);
      assert.equal(res.statusCode, 403, `${label} must be rejected with 403 on ${action}`);
      assert.equal(res.body.status, false);
    }
  }

  // 2. Whitelisted superadmin succeeds on hapusAuditLog and bersihkanAuditLog (older_than_30d & all)
  const oldIso = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000).toISOString();
  const recentIso = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
  const auditDocs = [
    {
      name: `projects/p/databases/(default)/documents/groups/${GID_A}/audit_log/LOG-OLD`,
      fields: {
        Timestamp: { stringValue: oldIso },
        Aksi: { stringValue: 'LOGIN_ADMIN' },
        Detail: { stringValue: 'old entry' },
        groupId: { stringValue: GID_A }
      }
    },
    {
      name: `projects/p/databases/(default)/documents/groups/${GID_A}/audit_log/LOG-NEW`,
      fields: {
        Timestamp: { stringValue: recentIso },
        Aksi: { stringValue: 'TAMBAH_TRANSAKSI' },
        Detail: { stringValue: 'recent entry' },
        groupId: { stringValue: GID_A }
      }
    }
  ];
  const prevFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const urlStr = String(url);
    const method = opts?.method || 'GET';
    if (urlStr.startsWith('https://oauth2.googleapis.com/')) return oauthResponse();
    if (urlStr.includes('/documents/settings/app_config')) {
      return Response.json({
        fields: {
          superadmin_emails: {
            arrayValue: { values: SA_WHITELIST.map((email) => ({ stringValue: email })) }
          }
        }
      });
    }
    const path = new URL(urlStr).pathname.split('/documents/')[1];
    if (method === 'GET' && path?.startsWith('_revoked_sessions/')) {
      return Response.json({}, { status: 404 });
    }
    if (method === 'GET' && path === `groups/${GID_A}`) {
      return Response.json({ fields: { nama: { stringValue: 'Grup Test A' }, groupId: { stringValue: GID_A } } });
    }
    if (method === 'PATCH' && (path === `groups/${GID_A}` || path?.includes('/audit_log/'))) {
      return Response.json({});
    }
    if (method === 'GET' && path === `groups/${GID_A}/audit_log/LOG-OLD`) {
      return Response.json(auditDocs[0]);
    }
    if (method === 'DELETE' && path === `groups/${GID_A}/audit_log/LOG-OLD`) {
      return Response.json({});
    }
    if (method === 'GET' && path === `groups/${GID_A}/audit_log`) {
      return Response.json({
        documents: [
          ...auditDocs,
          {
            name: `projects/p/databases/(default)/documents/groups/${GID_A}/audit_log/LOG-TOMB`,
            fields: {
              groupId: { stringValue: GID_A },
              Timestamp: { stringValue: '2026-12-27T10:00:00.000Z' },
              Aksi: { stringValue: 'BERSIHKAN_AUDIT' },
              Detail: { stringValue: '1 entri log audit dibersihkan (lebih dari 30 hari)' },
              Actor: { stringValue: SA_WHITELIST[0] },
              ActorRole: { stringValue: 'superadmin' }
            }
          }
        ]
      });
    }
    if (method === 'POST' && urlStr.includes(':commit')) {
      const body = JSON.parse(opts.body);
      return Response.json({ writeResults: (body.writes || []).map(() => ({})) });
    }
    return prevFetch(url, opts);
  });

  const delRes = mockRes();
  await handler({
    method: 'POST',
    headers: { 'x-forwarded-for': '198.51.100.71' },
    body: { action: 'hapusAuditLog', groupId: GID_A, sessionToken: saToken, idLog: 'LOG-OLD' }
  }, delRes);
  assert.equal(delRes.statusCode, 200);
  assert.equal(delRes.body.status, true);
  assert.equal(delRes.body.data.deletedId, 'LOG-OLD');

  const clear30Res = mockRes();
  await handler({
    method: 'POST',
    headers: { 'x-forwarded-for': '198.51.100.72' },
    body: { action: 'bersihkanAuditLog', groupId: GID_A, sessionToken: saToken, mode: 'older_than_30d' }
  }, clear30Res);
  assert.equal(clear30Res.statusCode, 200);
  assert.equal(clear30Res.body.status, true);
  assert.equal(clear30Res.body.data.mode, 'older_than_30d');
  assert.equal(clear30Res.body.data.deleted, 1);

  const clearAllRes = mockRes();
  await handler({
    method: 'POST',
    headers: { 'x-forwarded-for': '198.51.100.73' },
    body: { action: 'bersihkanAuditLog', groupId: GID_A, sessionToken: saToken, mode: 'all' }
  }, clearAllRes);
  assert.equal(clearAllRes.statusCode, 200);
  assert.equal(clearAllRes.body.status, true);
  assert.equal(clearAllRes.body.data.mode, 'all');
  assert.equal(clearAllRes.body.data.deleted, 3);

  // 3. BERSIHKAN_AUDIT tombstone is visible to member ('Pengurus') and group_admin ('Super Admin')
  const memberAuditRes = mockRes();
  await handler({
    method: 'POST',
    headers: { 'x-forwarded-for': '198.51.100.74' },
    body: { action: 'audit', groupId: GID_A, sessionToken: memberToken }
  }, memberAuditRes);
  assert.equal(memberAuditRes.statusCode, 200);
  const memberTomb = memberAuditRes.body.data.log.find((e) => e.Aksi === 'BERSIHKAN_AUDIT');
  assert.ok(memberTomb, 'member must see BERSIHKAN_AUDIT tombstone');
  assert.equal(memberTomb.Actor, 'Pengurus');
  assert.equal(memberTomb.ID_Log, 'LOG-TOMB', 'legacy doc without ID_Log field should fall back to doc ID');

  const adminAuditRes = mockRes();
  await handler({
    method: 'POST',
    headers: { 'x-forwarded-for': '198.51.100.75' },
    body: { action: 'audit', groupId: GID_A, sessionToken: adminToken }
  }, adminAuditRes);
  assert.equal(adminAuditRes.statusCode, 200);
  const adminTomb = adminAuditRes.body.data.log.find((e) => e.Aksi === 'BERSIHKAN_AUDIT');
  assert.ok(adminTomb, 'group_admin must see BERSIHKAN_AUDIT tombstone');
  assert.equal(adminTomb.Actor, 'Super Admin');
  assert.equal(adminTomb.ID_Log, 'LOG-TOMB');
});
