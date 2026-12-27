import { test } from 'node:test';
import assert from 'node:assert/strict';

const {
  addTransaction,
  addBulkTransactions,
  editTransaction,
  deleteDocument,
  deleteBulkTransactions,
  changeSkippedMonth,
  addMember,
  updateMemberStatus,
  addCategory,
  noteClientAudit,
  deleteAuditLogEntry,
  clearAuditLog,
  findDuplicateIuran,
  isIuranPayment,
  validateSnapshot,
  restoreSnapshot,
  WRITE_HANDLERS
} = await import('../api/_group-write.ts');
const { newId, iuranId } = await import('../api/_store.ts');

const GID = 'GRP-AAAA';
/** Rejections happen before Firestore is touched, so headers are never read. */
const NO_HEADERS = {};

/** Assert a handler rejected the input rather than proceeding to write it. */
const expectRejected = async (resultPromise, label) => {
  const result = await resultPromise;
  assert.equal(result.status, false, `${label} should have been rejected`);
  assert.equal(typeof result.message, 'string');
  assert.ok(result.message.length > 0, `${label} should explain the rejection`);
  return result;
};

/* ── Transactions ────────────────────────────────────────────────── */

test('addTransaction rejects invalid payloads', async () => {
  const bad = [
    ['missing dataForm', {}],
    ['missing nominal', { dataForm: { tipeArus: 'Masuk', idKategori: 'KAT-M1' } }],
    ['zero nominal', { dataForm: { nominal: 0, tipeArus: 'Masuk', idKategori: 'KAT-M1' } }],
    ['negative nominal', { dataForm: { nominal: -100, tipeArus: 'Masuk', idKategori: 'KAT-M1' } }],
    ['non-numeric nominal', { dataForm: { nominal: 'abc', tipeArus: 'Masuk', idKategori: 'KAT-M1' } }],
    ['absurd nominal', { dataForm: { nominal: 2e12, tipeArus: 'Masuk', idKategori: 'KAT-M1' } }],
    ['bad tipeArus', { dataForm: { nominal: 10000, tipeArus: 'Transfer', idKategori: 'KAT-M1' } }],
    ['missing kategori', { dataForm: { nominal: 10000, tipeArus: 'Masuk' } }],
    ['placeholder kategori', { dataForm: { nominal: 10000, tipeArus: 'Masuk', idKategori: '-' } }]
  ];

  for (const [label, payload] of bad) {
    await expectRejected(addTransaction(GID, payload, NO_HEADERS), `addTransaction: ${label}`);
  }
});

test('addBulkTransactions rejects empty and oversized lists', async () => {
  await expectRejected(addBulkTransactions(GID, { listTrx: [] }, NO_HEADERS), 'empty list');
  await expectRejected(addBulkTransactions(GID, {}, NO_HEADERS), 'missing list');

  const tooMany = Array.from({ length: 301 }, () => ({
    nominal: 10000, tipeArus: 'Masuk', idKategori: 'KAT-M1', idAnggota: 'ANG-1'
  }));
  await expectRejected(addBulkTransactions(GID, { listTrx: tooMany }, NO_HEADERS), 'oversized list');
});

test('addBulkTransactions rejects a list of invalid entries', async () => {
  await expectRejected(addBulkTransactions(GID, {
    listTrx: [{ nominal: 0, tipeArus: 'Masuk', idKategori: 'KAT-M1', idAnggota: 'ANG-1' }]
  }, NO_HEADERS), 'zero nominal entry');

  // Every entry targets the non-member placeholder, so nothing is left to insert.
  await expectRejected(addBulkTransactions(GID, {
    listTrx: [{ nominal: 10000, tipeArus: 'Masuk', idKategori: 'KAT-M1', idAnggota: '-' }]
  }, NO_HEADERS), 'all placeholders');
});

test('editTransaction requires an id and a valid body', async () => {
  await expectRejected(editTransaction(GID, { dataForm: { nominal: 10000, tipeArus: 'Masuk', idKategori: 'K' } }, NO_HEADERS), 'missing id');
  await expectRejected(editTransaction(GID, { idTransaksi: 'TRX-1', dataForm: { nominal: 0, tipeArus: 'Masuk', idKategori: 'K' } }, NO_HEADERS), 'zero nominal');
});

test('addTransaction honours a client-supplied Timestamp and ignores an invalid one', async () => {
  const originalFetch = globalThis.fetch;
  const patched = [];
  try {
    globalThis.fetch = async (url, options) => {
      const urlStr = String(url);
      if ((!options?.method || options.method === 'GET') && urlStr.includes('/kategori/KAT-1')) {
        return { ok: true, status: 200, json: async () => ({ fields: { ID_Kategori: { stringValue: 'KAT-1' }, Nama_Kategori: { stringValue: 'Operasional' }, Tipe: { stringValue: 'Keluar' } } }) };
      }
      if (options?.method === 'PATCH') {
        patched.push({ url: urlStr, body: JSON.parse(options.body) });
        return { ok: true, status: 200, json: async () => ({}) };
      }
      // audit log commit + anything else
      return { ok: true, status: 200, json: async () => ({ writeResults: [{}] }) };
    };

    // Operasional (non-iuran) so the write goes through fsPatch and we can read it back.
    const valid = await addTransaction(GID, {
      dataForm: {
        tipeArus: 'Keluar', idKategori: 'KAT-1', idAnggota: '-',
        nominal: 5000, keterangan: 'Beli spidol', timestamp: '2026-01-22T05:00:00.000Z'
      }
    }, { Authorization: 'Bearer test' });
    assert.equal(valid.status, true);
    assert.equal(valid.data.Timestamp, '2026-01-22T05:00:00.000Z', 'supplied timestamp must be stored verbatim');

    // A garbage timestamp is dropped, and the doc still gets a valid ISO (now).
    const bad = await addTransaction(GID, {
      dataForm: {
        tipeArus: 'Keluar', idKategori: 'KAT-1', idAnggota: '-',
        nominal: 5000, keterangan: 'Beli map', timestamp: 'bukan-tanggal'
      }
    }, { Authorization: 'Bearer test' });
    assert.equal(bad.status, true);
    assert.notEqual(bad.data.Timestamp, 'bukan-tanggal');
    assert.ok(!Number.isNaN(new Date(bad.data.Timestamp).getTime()), 'fallback timestamp must be a valid date');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('editTransaction moves document to target iuranId when period changes and deletes old document', async () => {
  const originalFetch = globalThis.fetch;
  const deletedDocs = [];
  const createdDocs = [];

  const janInput = { idAnggota: 'ANG-1', bulanIuran: 'Januari', tahunIuran: '2026' };
  const marInput = { idAnggota: 'ANG-1', bulanIuran: 'Maret', tahunIuran: '2026' };
  const janId = iuranId(GID, janInput);
  const marId = iuranId(GID, marInput);

  try {
    globalThis.fetch = async (url, options) => {
      const urlStr = String(url);
      if ((!options?.method || options.method === 'GET') && urlStr.includes('/kategori/KAT-1')) {
        return { ok: true, status: 200, json: async () => ({ fields: { ID_Kategori: { stringValue: 'KAT-1' }, Nama_Kategori: { stringValue: 'Iuran' }, Tipe: { stringValue: 'Masuk' } } }) };
      }
      // fsGet existing document
      if ((!options?.method || options.method === 'GET') && urlStr.includes(janId)) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            name: `projects/p/databases/(default)/documents/groups/${GID}/transaksi/${janId}`,
            fields: {
              ID_Transaksi: { stringValue: janId },
              Timestamp: { stringValue: '2026-01-01T00:00:00.000Z' },
              Tipe_Arus: { stringValue: 'Masuk' },
              ID_Kategori: { stringValue: 'KAT-1' },
              ID_Anggota: { stringValue: 'ANG-1' },
              Bulan_Iuran: { stringValue: 'Januari' },
              Tahun_Iuran: { stringValue: '2026' },
              Nominal: { integerValue: '10000' }
            }
          })
        };
      }
      // fsListAll (readTransactions) returns existing jan doc
      if ((!options?.method || options.method === 'GET') && urlStr.includes('pageSize=300')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            documents: [{
              name: `projects/p/databases/(default)/documents/groups/${GID}/transaksi/${janId}`,
              fields: {
                ID_Transaksi: { stringValue: janId },
                Tipe_Arus: { stringValue: 'Masuk' },
                ID_Anggota: { stringValue: 'ANG-1' },
                Bulan_Iuran: { stringValue: 'Januari' },
                Tahun_Iuran: { stringValue: '2026' }
              }
            }]
          })
        };
      }
      // fsCreateIfAbsent / audit (commit)
      if (options?.method === 'POST' && urlStr.includes(':commit')) {
        const body = JSON.parse(options.body);
        createdDocs.push(body);
        return { ok: true, status: 200, json: async () => ({ writeResults: [{}] }) };
      }
      // fsDelete
      if (options?.method === 'DELETE') {
        deletedDocs.push(urlStr);
        return { ok: true, status: 200, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };

    const res = await editTransaction(
      GID,
      {
        idTransaksi: janId,
        dataForm: {
          tipeArus: 'Masuk',
          idKategori: 'KAT-1',
          idAnggota: 'ANG-1',
          bulanIuran: 'Maret',
          tahunIuran: '2026',
          nominal: 10000,
          keterangan: 'Pindah ke Maret'
        }
      },
      { Authorization: 'Bearer test' }
    );

    assert.equal(res.status, true);
    assert.equal(res.data.idTransaksi, marId);
    const commitBatch = createdDocs.find((b) => JSON.stringify(b).includes(marId));
    assert.ok(commitBatch, 'new marId document should be created in a commit batch');
    assert.ok(
      commitBatch.writes.some((w) => w.delete && w.delete.includes(janId)),
      'old janId document should be atomically deleted in the same commit batch'
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('addBulkTransactions uses fsCreateIfAbsent precondition and handles duplicates gracefully', async () => {
  const originalFetch = globalThis.fetch;
  const dupId = iuranId(GID, { idAnggota: 'ANG-DUP', bulanIuran: 'Januari', tahunIuran: '2026' });

  try {
    globalThis.fetch = async (url, options) => {
      const urlStr = String(url);
      if ((!options?.method || options.method === 'GET') && urlStr.includes('/kategori/KAT-1')) {
        return { ok: true, status: 200, json: async () => ({ fields: { ID_Kategori: { stringValue: 'KAT-1' }, Nama_Kategori: { stringValue: 'Iuran' }, Tipe: { stringValue: 'Masuk' } } }) };
      }
      // readTransactions (fsListAll) returns empty
      if ((!options?.method || options.method === 'GET') && urlStr.includes('pageSize=300')) {
        return { ok: true, status: 200, json: async () => ({ documents: [] }) };
      }
      // Simulate fsCreateIfAbsent: first member succeeds, second fails precondition (already exists)
      if (options?.method === 'POST' && urlStr.includes(':commit')) {
        const body = JSON.parse(options.body);
        const writeName = body.writes?.[0]?.update?.name || '';
        if (writeName.includes(dupId)) {
          return {
            ok: false,
            status: 409,
            text: async () => 'FAILED_PRECONDITION: document already exists'
          };
        }
        return { ok: true, status: 200, json: async () => ({ writeResults: [{}] }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };

    const payload = {
      listTrx: [
        { tipeArus: 'Masuk', idKategori: 'KAT-1', idAnggota: 'ANG-OK', bulanIuran: 'Januari', tahunIuran: '2026', nominal: 10000 },
        { tipeArus: 'Masuk', idKategori: 'KAT-1', idAnggota: 'ANG-DUP', bulanIuran: 'Januari', tahunIuran: '2026', nominal: 10000 }
      ]
    };

    const res = await addBulkTransactions(GID, payload, { Authorization: 'Bearer test' });
    assert.equal(res.status, true);
    assert.equal(res.data.inserted, 1);
    assert.deepEqual(res.data.skipped, ['ANG-DUP']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('addBulkTransactions tolerates individual row network failure without crashing entire batch', async () => {
  const originalFetch = globalThis.fetch;
  const failId = iuranId(GID, { idAnggota: 'ANG-FAIL', bulanIuran: 'Februari', tahunIuran: '2026' });

  try {
    globalThis.fetch = async (url, options) => {
      const urlStr = String(url);
      if ((!options?.method || options.method === 'GET') && urlStr.includes('/kategori/KAT-1')) {
        return { ok: true, status: 200, json: async () => ({ fields: { ID_Kategori: { stringValue: 'KAT-1' }, Nama_Kategori: { stringValue: 'Iuran' }, Tipe: { stringValue: 'Masuk' } } }) };
      }
      if ((!options?.method || options.method === 'GET') && urlStr.includes('pageSize=300')) {
        return { ok: true, status: 200, json: async () => ({ documents: [] }) };
      }
      if (options?.method === 'POST' && urlStr.includes(':commit')) {
        const body = JSON.parse(options.body);
        const writeName = body.writes?.[0]?.update?.name || '';
        if (writeName.includes(failId)) {
          throw new Error('Simulated network disconnect on row commit');
        }
        return { ok: true, status: 200, json: async () => ({ writeResults: [{}] }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };

    const payload = {
      listTrx: [
        { tipeArus: 'Masuk', idKategori: 'KAT-1', idAnggota: 'ANG-PASS', bulanIuran: 'Februari', tahunIuran: '2026', nominal: 15000 },
        { tipeArus: 'Masuk', idKategori: 'KAT-1', idAnggota: 'ANG-FAIL', bulanIuran: 'Februari', tahunIuran: '2026', nominal: 15000 }
      ]
    };

    const res = await addBulkTransactions(GID, payload, { Authorization: 'Bearer test' });
    assert.equal(res.status, true);
    assert.equal(res.data.inserted, 1);
    assert.deepEqual(res.data.skipped, ['ANG-FAIL']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

/* ── Deletion ────────────────────────────────────────────────────── */

test('deleteDocument only allows the three data collections', async () => {
  // Anything credential-bearing must be unreachable through this handler.
  for (const collection of ['private', 'settings', 'groups', 'anggota_extra', '']) {
    await expectRejected(
      deleteDocument(GID, { targetCollection: collection, id: 'X' }, NO_HEADERS),
      `deleteDocument: ${collection || '(empty)'}`
    );
  }

  await expectRejected(deleteDocument(GID, { targetCollection: 'transaksi' }, NO_HEADERS), 'missing id');
});

test('deleteBulkTransactions rejects empty, oversized, and invalid id lists', async () => {
  await expectRejected(deleteBulkTransactions(GID, {}, NO_HEADERS), 'missing ids');
  await expectRejected(deleteBulkTransactions(GID, { ids: [] }, NO_HEADERS), 'empty ids');
  await expectRejected(deleteBulkTransactions(GID, { idTransaksiList: [] }, NO_HEADERS), 'empty idTransaksiList');

  const tooMany = Array.from({ length: 201 }, (_, i) => `TRX-${i}`);
  await expectRejected(deleteBulkTransactions(GID, { ids: tooMany }, NO_HEADERS), 'oversized ids');

  const badIds = ['../foo', '..', 'foo/bar', '../../../settings/app_config', 'id with spaces', 'id!@#', ''];
  for (const badId of badIds) {
    await expectRejected(
      deleteBulkTransactions(GID, { ids: ['TRX-OK', badId] }, NO_HEADERS),
      `deleteBulkTransactions bad id: ${badId || '(empty)'}`
    );
  }
});

test('deleteBulkTransactions atomically deletes transactions and proofs in one commit with one audit log and dedupes IDs', async () => {
  const originalFetch = globalThis.fetch;
  const commits = [];
  const auditCommits = [];
  const existing = new Map([
    ['TRX-1', { groupId: GID }],
    ['TRX-2', { groupId: GID }],
    ['TRX-LEGACY', {}],
    ['TRX-OTHER', { groupId: 'GRP-OTHER' }]
  ]);

  try {
    globalThis.fetch = async (url, options) => {
      const urlStr = String(url);
      if ((!options?.method || options.method === 'GET') && urlStr.includes('/transaksi/')) {
        const id = decodeURIComponent(urlStr.split('/transaksi/')[1].split('?')[0]);
        if (existing.has(id)) {
          const meta = existing.get(id);
          const fields = { ID_Transaksi: { stringValue: id } };
          if (meta.groupId) fields.groupId = { stringValue: meta.groupId };
          return {
            ok: true,
            status: 200,
            json: async () => ({
              name: `projects/p/databases/(default)/documents/groups/${GID}/transaksi/${id}`,
              fields
            })
          };
        }
        return { ok: false, status: 404, text: async () => 'NOT_FOUND' };
      }
      if (options?.method === 'PATCH' && urlStr.includes('/audit_log/')) {
        auditCommits.push(JSON.parse(options.body));
        return { ok: true, status: 200, json: async () => ({}) };
      }
      if (options?.method === 'POST' && urlStr.includes(':commit')) {
        const body = JSON.parse(options.body);
        const writes = body.writes || [];
        commits.push(body);
        return { ok: true, status: 200, json: async () => ({ writeResults: writes.map(() => ({})) }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };

    const res = await deleteBulkTransactions(
      GID,
      { ids: ['TRX-1', 'TRX-2', 'TRX-1', 'TRX-LEGACY', 'TRX-MISSING', 'TRX-OTHER'] },
      { Authorization: 'Bearer test' }
    );

    assert.equal(res.status, true);
    assert.equal(res.data.deleted, 3);
    assert.deepEqual(res.data.deletedIds, ['TRX-1', 'TRX-2', 'TRX-LEGACY']);
    assert.deepEqual(res.data.notFoundIds, ['TRX-MISSING', 'TRX-OTHER']);

    // Exactly ONE batch commit deleting both transaksi and bukti docs (no exists precondition)
    assert.equal(commits.length, 1, 'should execute exactly one fsCommit for all deletes');
    const writes = commits[0].writes;
    assert.equal(writes.length, 6, '3 transaksi deletes + 3 bukti deletes');
    for (const w of writes) {
      assert.ok(w.delete, 'every write should be a delete');
      assert.equal(w.currentDocument, undefined, 'bulk deletes must not set currentDocument precondition');
    }
    assert.ok(writes.some((w) => w.delete.endsWith(`/groups/${GID}/transaksi/TRX-1`)));
    assert.ok(writes.some((w) => w.delete.endsWith(`/groups/${GID}/transaction_proofs/TRX-1`)));
    assert.ok(writes.some((w) => w.delete.endsWith(`/groups/${GID}/transaksi/TRX-2`)));
    assert.ok(writes.some((w) => w.delete.endsWith(`/groups/${GID}/transaction_proofs/TRX-2`)));
    assert.ok(writes.some((w) => w.delete.endsWith(`/groups/${GID}/transaksi/TRX-LEGACY`)));
    assert.ok(writes.some((w) => w.delete.endsWith(`/groups/${GID}/transaction_proofs/TRX-LEGACY`)));

    // Exactly ONE audit log entry with action HAPUS_TRANSAKSI_MASSAL
    assert.equal(auditCommits.length, 1, 'should write exactly one audit entry');
    const auditFields = auditCommits[0].fields;
    assert.equal(auditFields.Aksi.stringValue, 'HAPUS_TRANSAKSI_MASSAL');
    assert.match(auditFields.Detail.stringValue, /3 transaksi/);

    // If all requested docs belong to another group or do not exist, reject cleanly without committing
    const resNone = await deleteBulkTransactions(
      GID,
      { idTransaksiList: ['TRX-MISSING', 'TRX-OTHER'] },
      { Authorization: 'Bearer test' }
    );
    assert.equal(resNone.status, false);
    assert.match(resNone.message, /tidak ditemukan/i);
    assert.equal(commits.length, 1, 'must not commit when nothing is deletable');
    assert.equal(auditCommits.length, 1, 'must not write audit log when nothing is deleted');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('deleteDocument rejects path traversal or invalid characters in id', async () => {
  const badIds = ['../foo', '..', 'foo/bar', 'a..b', '../../../settings/app_config', 'id with spaces', 'id!@#'];
  for (const badId of badIds) {
    await expectRejected(
      deleteDocument(GID, { targetCollection: 'transaksi', id: badId }, NO_HEADERS),
      `deleteDocument bad id: ${badId}`
    );
  }
});

test('deleteDocument refuses deleting member or category referenced by transactions', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url, options) => {
      const urlStr = String(url);
      // fsGet existing member
      if ((!options?.method || options.method === 'GET') && urlStr.includes('anggota/ANG-REF')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            name: `projects/p/databases/(default)/documents/groups/${GID}/anggota/ANG-REF`,
            fields: { ID_Anggota: { stringValue: 'ANG-REF' }, Nama_Anggota: { stringValue: 'Anggota Aktif' } }
          })
        };
      }
      // fsGet existing category
      if ((!options?.method || options.method === 'GET') && urlStr.includes('kategori/KAT-REF')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            name: `projects/p/databases/(default)/documents/groups/${GID}/kategori/KAT-REF`,
            fields: { ID_Kategori: { stringValue: 'KAT-REF' }, Nama_Kategori: { stringValue: 'Iuran' } }
          })
        };
      }
      // readTransactions (fsListAll) returning 1 transaction referencing ANG-REF and KAT-REF
      if ((!options?.method || options.method === 'GET') && urlStr.includes('pageSize=300')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            documents: [{
              name: `projects/p/databases/(default)/documents/groups/${GID}/transaksi/TRX-1`,
              fields: {
                ID_Transaksi: { stringValue: 'TRX-1' },
                ID_Anggota: { stringValue: 'ANG-REF' },
                ID_Kategori: { stringValue: 'KAT-REF' },
                Tipe_Arus: { stringValue: 'Masuk' }
              }
            }]
          })
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };

    const resMember = await deleteDocument(
      GID,
      { targetCollection: 'anggota', id: 'ANG-REF' },
      { Authorization: 'Bearer test' }
    );
    assert.equal(resMember.status, false);
    assert.match(resMember.message, /1 transaksi masih merujuk anggota ini/);

    const resCat = await deleteDocument(
      GID,
      { targetCollection: 'kategori', id: 'KAT-REF' },
      { Authorization: 'Bearer test' }
    );
    assert.equal(resCat.status, false);
    assert.match(resCat.message, /1 transaksi masih merujuk kategori ini/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('editTransaction rejects path traversal or invalid characters in idTarget', async () => {
  const badIds = ['../foo', '..', 'foo/bar', '../../../settings/app_config', 'id with spaces'];
  for (const badId of badIds) {
    await expectRejected(
      editTransaction(GID, { idTransaksi: badId, dataForm: { nominal: 10000, tipeArus: 'Masuk', idKategori: 'KAT-1' } }, NO_HEADERS),
      `editTransaction bad idTarget: ${badId}`
    );
  }
});

test('updateMemberStatus rejects path traversal or invalid characters in idAnggota', async () => {
  const badIds = ['../foo', '..', 'foo/bar', '../../../settings/app_config', 'id with spaces'];
  for (const badId of badIds) {
    await expectRejected(
      updateMemberStatus(GID, { idAnggota: badId, statusAktif: 'Aktif' }, NO_HEADERS),
      `updateMemberStatus bad idAnggota: ${badId}`
    );
  }
});

/* ── Skipped months ──────────────────────────────────────────────── */

test('changeSkippedMonth requires an MM-YYYY value', async () => {
  const bad = ['', '6-2026', '13-2026', '00-2026', '2026-06', 'Juni-2026', '06/2026'];

  for (const month of bad) {
    await expectRejected(
      changeSkippedMonth(GID, { month }, NO_HEADERS, true),
      `changeSkippedMonth: ${month || '(empty)'}`
    );
    await expectRejected(
      changeSkippedMonth(GID, { month }, NO_HEADERS, false),
      `changeSkippedMonth remove: ${month || '(empty)'}`
    );
  }
});

/* ── Members ─────────────────────────────────────────────────────── */

test('addMember requires a name of at least two characters', async () => {
  await expectRejected(addMember(GID, {}, NO_HEADERS), 'missing name');
  await expectRejected(addMember(GID, { nama: '' }, NO_HEADERS), 'empty name');
  await expectRejected(addMember(GID, { nama: '   ' }, NO_HEADERS), 'whitespace name');
  await expectRejected(addMember(GID, { nama: 'A' }, NO_HEADERS), 'one-character name');
});

test('updateMemberStatus requires a valid status', async () => {
  await expectRejected(updateMemberStatus(GID, { idAnggota: 'ANG-1', statusAktif: 'Aktif!' }, NO_HEADERS), 'bad status');
  await expectRejected(updateMemberStatus(GID, { statusAktif: 'Aktif' }, NO_HEADERS), 'missing id');
});

/* ── Categories ──────────────────────────────────────────────────── */

test('addCategory requires a name and a valid type', async () => {
  await expectRejected(addCategory(GID, { nama: 'Iuran', tipe: 'Transfer' }, NO_HEADERS), 'bad type');
  await expectRejected(addCategory(GID, { tipe: 'Masuk' }, NO_HEADERS), 'missing name');
  await expectRejected(addCategory(GID, { nama: 'Sumbangan' }, NO_HEADERS), 'missing type');
});

/* ── Client-reported audit ───────────────────────────────────────── */

test('noteClientAudit only accepts the allow-listed actions', async () => {
  // Everything the server records itself must be rejected here, otherwise a
  // member could forge entries in the audit log.
  const forbidden = [
    'TAMBAH_TRANSAKSI',
    'HAPUS_TRANSAKSI',
    'STATUS_ANGGOTA',
    'LOGIN_ADMIN',
    'BUAT_GRUP',
    'UBAH_KREDENSIAL_ADMIN',
    '',
    'anything'
  ];

  for (const aksi of forbidden) {
    await expectRejected(noteClientAudit(GID, { aksi }, NO_HEADERS), `noteClientAudit: ${aksi || '(empty)'}`);
  }
});

/* ── Duplicate detection ─────────────────────────────────────────── */

test('findDuplicateIuran matches only the same member and period with Tipe_Arus Masuk', () => {
  const transactions = [
    { ID_Anggota: 'ANG-1', Bulan_Iuran: 'Januari', Tahun_Iuran: '2026', Tipe_Arus: 'Masuk' },
    { ID_Anggota: 'ANG-1', Bulan_Iuran: 'Februari', Tahun_Iuran: '2026', Tipe_Arus: 'Masuk' },
    { ID_Anggota: 'ANG-2', Bulan_Iuran: 'Januari', Tahun_Iuran: '2026', Tipe_Arus: 'Masuk' }
  ];

  assert.ok(findDuplicateIuran(transactions, { idAnggota: 'ANG-1', bulanIuran: 'Januari', tahunIuran: '2026' }));
  assert.ok(findDuplicateIuran(transactions, { idAnggota: 'ANG-2', bulanIuran: 'Januari', tahunIuran: '2026' }));
  assert.equal(findDuplicateIuran(transactions, { idAnggota: 'ANG-1', bulanIuran: 'Maret', tahunIuran: '2026' }), undefined);
  assert.equal(findDuplicateIuran(transactions, { idAnggota: 'ANG-3', bulanIuran: 'Januari', tahunIuran: '2026' }), undefined);
});

test('findDuplicateIuran compares the year as a string', () => {
  // Years arrive as strings from Firestore but may be numbers in a payload.
  const transactions = [{ ID_Anggota: 'ANG-1', Bulan_Iuran: 'Januari', Tahun_Iuran: '2026', Tipe_Arus: 'Masuk' }];
  assert.ok(findDuplicateIuran(transactions, { idAnggota: 'ANG-1', bulanIuran: 'Januari', tahunIuran: 2026 }));
});

test('findDuplicateIuran ignores transaction with excludeId', () => {
  const transactions = [
    { ID_Transaksi: 'TRX-101', ID_Anggota: 'ANG-1', Bulan_Iuran: 'Januari', Tahun_Iuran: '2026', Tipe_Arus: 'Masuk' },
    { ID_Transaksi: 'TRX-102', ID_Anggota: 'ANG-1', Bulan_Iuran: 'Februari', Tahun_Iuran: '2026', Tipe_Arus: 'Masuk' }
  ];
  assert.equal(findDuplicateIuran(transactions, { idAnggota: 'ANG-1', bulanIuran: 'Januari', tahunIuran: '2026' }, 'TRX-101'), undefined);
  assert.ok(findDuplicateIuran(transactions, { idAnggota: 'ANG-1', bulanIuran: 'Januari', tahunIuran: '2026' }, 'TRX-999'));
});

test('findDuplicateIuran ignores transactions with Tipe_Arus Keluar', () => {
  const transactions = [
    { ID_Anggota: 'ANG-1', Bulan_Iuran: 'Januari', Tahun_Iuran: '2026', Tipe_Arus: 'Keluar' }
  ];
  assert.equal(findDuplicateIuran(transactions, { idAnggota: 'ANG-1', bulanIuran: 'Januari', tahunIuran: '2026' }), undefined);
});

test('isIuranPayment requires Tipe_Arus Masuk and valid member & period', () => {
  assert.equal(isIuranPayment({ tipeArus: 'Masuk', idAnggota: 'ANG-1', bulanIuran: 'Januari', tahunIuran: '2026' }), true);
  assert.equal(isIuranPayment({ tipeArus: 'Keluar', idAnggota: 'ANG-1', bulanIuran: 'Januari', tahunIuran: '2026' }), false);
  assert.equal(isIuranPayment({ tipeArus: 'Masuk', idAnggota: '-', bulanIuran: 'Januari', tahunIuran: '2026' }), false);
  assert.equal(isIuranPayment({ tipeArus: 'Masuk', idAnggota: 'ANG-1', bulanIuran: '-', tahunIuran: '2026' }), false);
  assert.equal(isIuranPayment({ tipeArus: 'Masuk', idAnggota: 'ANG-1', bulanIuran: 'Januari', tahunIuran: '-' }), false);
});

/* ── Dispatch table ──────────────────────────────────────────────── */

test('the write dispatch table exposes exactly the expected actions', () => {
  const expected = [
    'tambahTransaksi',
    'tambahTransaksiMassal',
    'editTransaksi',
    'hapusTransaksi',
    'hapusTransaksiMassal',
    'hapusAnggota',
    'hapusKategori',
    'tambahAnggota',
    'updateStatusAnggota',
    'tambahKategori',
    'addSkippedMonth',
    'removeSkippedMonth',
    'setKasStart',
    'setMonthlyFee',
    'setPaymentAccount',
    'catatAktivitas',
    'hapusAuditLog',
    'bersihkanAuditLog',
    'restoreSnapshot'
  ];

  assert.deepEqual(Object.keys(WRITE_HANDLERS).sort(), [...expected].sort());
  for (const [name, handler] of Object.entries(WRITE_HANDLERS)) {
    assert.equal(typeof handler, 'function', `${name} must be a function`);
  }
});

/* ── Snapshot restore guards ─────────────────────────────────────── */

test('restoreSnapshot rejects malformed snapshot payload before touching Firestore', async () => {
  await expectRejected(restoreSnapshot(GID, {}, NO_HEADERS), 'empty payload');
  await expectRejected(restoreSnapshot(GID, { data: {} }, NO_HEADERS), 'missing collections');
  await expectRejected(restoreSnapshot(GID, { data: { anggota: 'not an array', transaksi: [] } }, NO_HEADERS), 'invalid anggota type');
});

test('restoreSnapshot rejects document IDs with path traversal or invalid characters', async () => {
  await expectRejected(
    restoreSnapshot(GID, {
      data: {
        anggota: [{ ID_Anggota: '../../../settings/app_config', Nama_Anggota: 'Bad' }],
        kategori: [],
        transaksi: []
      }
    }, NO_HEADERS),
    'bad anggota id'
  );

  await expectRejected(
    restoreSnapshot(GID, {
      data: {
        anggota: [{ ID_Anggota: 'ANG-1', Nama_Anggota: 'Ok' }],
        kategori: [{ ID_Kategori: '../bad_cat', Tipe: 'Masuk' }],
        transaksi: []
      }
    }, NO_HEADERS),
    'bad kategori id'
  );

  await expectRejected(
    restoreSnapshot(GID, {
      data: {
        anggota: [{ ID_Anggota: 'ANG-1', Nama_Anggota: 'Ok' }],
        kategori: [{ ID_Kategori: 'KAT-1', Nama_Kategori: 'Iuran', Tipe: 'Masuk' }],
        transaksi: [{ ID_Transaksi: '../../private/config', nominal: 1000, tipeArus: 'Masuk', idKategori: 'KAT-1' }]
      }
    }, NO_HEADERS),
    'bad transaksi id'
  );
});

test('restoreSnapshot rejects snapshot with duplicate IDs before touching Firestore', async () => {
  // Duplicate anggota
  const resAng = await expectRejected(
    restoreSnapshot(
      GID,
      {
        data: {
          anggota: [
            { ID_Anggota: 'ANG-1', Nama_Anggota: 'Anggota Satu' },
            { ID_Anggota: 'ANG-1', Nama_Anggota: 'Anggota Kembar' }
          ],
          kategori: [{ ID_Kategori: 'KAT-1', Nama_Kategori: 'Iuran', Tipe: 'Masuk' }],
          transaksi: []
        }
      },
      NO_HEADERS
    ),
    'duplicate ID_Anggota'
  );
  assert.match(resAng.message, /duplikat ID_Anggota/);

  // Duplicate kategori
  const resKat = await expectRejected(
    restoreSnapshot(
      GID,
      {
        data: {
          anggota: [{ ID_Anggota: 'ANG-1', Nama_Anggota: 'Anggota Satu' }],
          kategori: [
            { ID_Kategori: 'KAT-1', Nama_Kategori: 'Iuran', Tipe: 'Masuk' },
            { ID_Kategori: 'KAT-1', Nama_Kategori: 'Keluar', Tipe: 'Keluar' }
          ],
          transaksi: []
        }
      },
      NO_HEADERS
    ),
    'duplicate ID_Kategori'
  );
  assert.match(resKat.message, /duplikat ID_Kategori/);

  // Duplicate transaksi
  const resTrx = await expectRejected(
    restoreSnapshot(
      GID,
      {
        data: {
          anggota: [{ ID_Anggota: 'ANG-1', Nama_Anggota: 'Anggota Satu' }],
          kategori: [{ ID_Kategori: 'KAT-1', Nama_Kategori: 'Iuran', Tipe: 'Masuk' }],
          transaksi: [
            { ID_Transaksi: 'TRX-101', Nominal: 10000, Tipe_Arus: 'Masuk', ID_Kategori: 'KAT-1' },
            { ID_Transaksi: 'TRX-101', Nominal: 20000, Tipe_Arus: 'Masuk', ID_Kategori: 'KAT-1' }
          ]
        }
      },
      NO_HEADERS
    ),
    'duplicate ID_Transaksi'
  );
  assert.match(resTrx.message, /duplikat ID_Transaksi/);
});

test('restoreSnapshot rejects snapshot exceeding collection limits', async () => {
  const overAng = Array.from({ length: 1001 }, (_, i) => ({ ID_Anggota: `A-${i}`, Nama_Anggota: `User ${i}` }));
  const resAng = await expectRejected(
    restoreSnapshot(GID, { data: { anggota: overAng, transaksi: [] } }, NO_HEADERS),
    'over 1000 anggota'
  );
  assert.match(resAng.message, /batas maksimum anggota/);

  const overTrx = Array.from({ length: 10001 }, (_, i) => ({
    ID_Transaksi: `T-${i}`,
    Nominal: 1000,
    Tipe_Arus: 'Masuk',
    ID_Kategori: 'KAT-1'
  }));
  const resTrx = await expectRejected(
    restoreSnapshot(GID, { data: { anggota: [], transaksi: overTrx } }, NO_HEADERS),
    'over 10000 transaksi'
  );
  assert.match(resTrx.message, /batas maksimum transaksi/);
});

test('restoreSnapshot rejects non-array kategori or skippedMonths', async () => {
  const resKat = await expectRejected(
    restoreSnapshot(GID, { data: { anggota: [], transaksi: [], kategori: 'invalid-string' } }, NO_HEADERS),
    'non-array kategori'
  );
  assert.match(resKat.message, /kategori bukan array/);

  const resSkip = await expectRejected(
    restoreSnapshot(GID, { data: { anggota: [], transaksi: [], skippedMonths: { bad: true } } }, NO_HEADERS),
    'non-array skippedMonths'
  );
  assert.match(resSkip.message, /bulan dilewati bukan array/);
});

test('validateSnapshot accepts realistic snapshot shape produced by exportJSONBackup', () => {
  const realisticSnapshot = {
    anggota: [
      {
        ID_Anggota: 'ANG-1',
        Nama_Anggota: 'Budi Santoso',
        Nomor_WA: '08123456789',
        Status_Aktif: 'Aktif'
      }
    ],
    kategori: [
      {
        ID_Kategori: 'KAT-1',
        Nama_Kategori: 'Iuran Bulanan',
        Tipe: 'Masuk'
      }
    ],
    transaksi: [
      {
        ID_Transaksi: 'TRX-977FA9E41BD0DF20',
        Timestamp: '2026-03-20T10:00:00.000Z',
        Tipe_Arus: 'Masuk',
        ID_Kategori: 'KAT-1',
        ID_Anggota: 'ANG-1',
        Bulan_Iuran: 'Maret',
        Tahun_Iuran: '2026',
        Nominal: 10000,
        Keterangan: 'Iuran Kas Maret'
      }
    ],
    skippedMonths: ['01-2026']
  };

  const validated = validateSnapshot(realisticSnapshot);
  assert.equal(validated.valid, true);
  assert.equal(validated.data.transaksi.length, 1);
  assert.equal(validated.data.transaksi[0].ID_Transaksi, 'TRX-977FA9E41BD0DF20');
  assert.equal(validated.data.transaksi[0].Nominal, 10000);
});

/* ── Identifier generation & entropy ─────────────────────────────── */

test('newId enforces entropy floor and generates distinct values', () => {
  const samples = new Set();
  for (let i = 0; i < 500; i++) {
    const id = newId('TRX');
    assert.ok(id.startsWith('TRX-'), `Expected TRX- prefix, got: ${id}`);
    // Floor is 8 bytes = 16 hex characters
    const hexPart = id.replace('TRX-', '');
    assert.ok(hexPart.length >= 16, `Expected hex part to be >= 16 chars, got ${hexPart.length} (${id})`);
    samples.add(id);
  }
  assert.equal(samples.size, 500, 'All 500 generated IDs must be strictly unique');
});

test('iuranId produces deterministic hash-based IDs', () => {
  const inputA = { idAnggota: 'ANG-01', bulanIuran: 'Januari', tahunIuran: '2026' };
  const inputB = { idAnggota: 'ANG-01', bulanIuran: 'Februari', tahunIuran: '2026' };

  const idA1 = iuranId(GID, inputA);
  const idA2 = iuranId(GID, inputA);
  const idB = iuranId(GID, inputB);

  assert.equal(idA1, idA2, 'Same input must produce identical iuranId');
  assert.notEqual(idA1, idB, 'Different periods must produce distinct iuranIds');
  assert.ok(idA1.startsWith('TRX-'), `Expected TRX- prefix, got ${idA1}`);
  assert.equal(idA1.replace('TRX-', '').length, 24, 'Hex digest length should be 24 chars');
});

test('L-01b: editTransaction proof move uses updateTime precondition', async () => {
  const originalFetch = globalThis.fetch;
  try {
    // Proof move precondition check
    const janInput = { idAnggota: 'ANG-1', bulanIuran: 'Januari', tahunIuran: '2026' };
    const janId = iuranId(GID, janInput);
    const proofUpdateTime = '2026-04-01T12:34:56.000Z';
    let capturedWrites = [];
    globalThis.fetch = async (url, options) => {
      const urlStr = String(url);
      if ((!options?.method || options.method === 'GET') && urlStr.includes('/kategori/KAT-1')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            fields: { ID_Kategori: { stringValue: 'KAT-1' }, Nama_Kategori: { stringValue: 'Iuran' }, Tipe: { stringValue: 'Masuk' } }
          })
        };
      }
      if ((!options?.method || options.method === 'GET') && urlStr.includes(`/transaction_proofs/${janId}`)) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            updateTime: proofUpdateTime,
            fields: { groupId: { stringValue: GID }, idTransaksi: { stringValue: janId }, name: { stringValue: 'p.png' } }
          })
        };
      }
      if ((!options?.method || options.method === 'GET') && urlStr.includes(`/transaksi/${janId}`)) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            fields: {
              ID_Transaksi: { stringValue: janId },
              Tipe_Arus: { stringValue: 'Masuk' },
              ID_Kategori: { stringValue: 'KAT-1' },
              ID_Anggota: { stringValue: 'ANG-1' },
              Bulan_Iuran: { stringValue: 'Januari' },
              Tahun_Iuran: { stringValue: '2026' },
              Nominal: { integerValue: '10000' }
            }
          })
        };
      }
      if ((!options?.method || options.method === 'GET') && urlStr.includes('pageSize=300')) {
        return { ok: true, status: 200, json: async () => ({ documents: [] }) };
      }
      if (options?.method === 'POST' && urlStr.includes(':commit')) {
        capturedWrites.push(...(JSON.parse(options.body).writes || []));
        return { ok: true, status: 200, json: async () => ({ writeResults: [{}] }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };

    const editRes = await editTransaction(GID, {
      idTransaksi: janId,
      dataForm: {
        tipeArus: 'Masuk',
        idKategori: 'KAT-1',
        idAnggota: 'ANG-1',
        bulanIuran: 'April',
        tahunIuran: '2026',
        nominal: 10000
      }
    }, { Authorization: 'Bearer test' });
    assert.equal(editRes.status, true);
    const proofDelete = capturedWrites.find((w) => w.delete && w.delete.includes(`/transaction_proofs/${janId}`));
    assert.ok(proofDelete, 'old proof delete write must be included');
    assert.deepEqual(proofDelete.currentDocument, { updateTime: proofUpdateTime });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('rich audit logs capture Before->After diffs, snapshot details, bulk totals, Actor, TargetId, and mask WA', async () => {
  const originalFetch = globalThis.fetch;
  const auditLogs = [];
  const saSession = { role: 'superadmin', email: 'boss@finkas.test' };
  const adminSession = { role: 'group_admin', email: 'bendahara@grup.test' };

  try {
    globalThis.fetch = async (url, options) => {
      const urlStr = String(url);
      if (options?.method === 'PATCH' && urlStr.includes('/audit_log/')) {
        auditLogs.push(JSON.parse(options.body).fields);
        return { ok: true, status: 200, json: async () => ({}) };
      }
      if ((!options?.method || options.method === 'GET') && urlStr.includes('/kategori/KAT-1')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            fields: { ID_Kategori: { stringValue: 'KAT-1' }, Nama_Kategori: { stringValue: 'Operasional' }, Tipe: { stringValue: 'Keluar' } }
          })
        };
      }
      if ((!options?.method || options.method === 'GET') && urlStr.includes('/transaksi/TRX-EDIT')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            fields: {
              ID_Transaksi: { stringValue: 'TRX-EDIT' },
              Tipe_Arus: { stringValue: 'Keluar' },
              ID_Kategori: { stringValue: 'KAT-1' },
              ID_Anggota: { stringValue: '-' },
              Bulan_Iuran: { stringValue: '-' },
              Tahun_Iuran: { stringValue: '-' },
              Nominal: { integerValue: '10000' },
              Keterangan: { stringValue: 'Lama' },
              groupId: { stringValue: GID }
            }
          })
        };
      }
      if ((!options?.method || options.method === 'GET') && urlStr.includes('/transaksi/TRX-B1')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            fields: { ID_Transaksi: { stringValue: 'TRX-B1' }, Nominal: { integerValue: '15000' }, groupId: { stringValue: GID } }
          })
        };
      }
      if ((!options?.method || options.method === 'GET') && urlStr.includes('/transaksi/TRX-B2')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            fields: { ID_Transaksi: { stringValue: 'TRX-B2' }, Nominal: { integerValue: '25000' }, groupId: { stringValue: GID } }
          })
        };
      }
      if ((!options?.method || options.method === 'GET') && urlStr.includes('/anggota/ANG-WA')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            fields: {
              ID_Anggota: { stringValue: 'ANG-WA' },
              Nama_Anggota: { stringValue: 'Siti' },
              Status_Aktif: { stringValue: 'Aktif' },
              Nomor_WA: { stringValue: '0811111111' }
            }
          })
        };
      }
      if (options?.method === 'POST' && urlStr.includes(':commit')) {
        const body = JSON.parse(options.body);
        return { ok: true, status: 200, json: async () => ({ writeResults: (body.writes || []).map(() => ({})) }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };

    // 1. EDIT_TRANSAKSI Before -> After diff + Actor + TargetId
    const editRes = await editTransaction(
      GID,
      {
        idTransaksi: 'TRX-EDIT',
        dataForm: {
          tipeArus: 'Keluar',
          idKategori: 'KAT-1',
          idAnggota: '-',
          nominal: 25000,
          keterangan: 'Baru'
        }
      },
      { Authorization: 'Bearer test' },
      saSession
    );
    assert.equal(editRes.status, true);
    const editAudit = auditLogs.find((l) => l.Aksi.stringValue === 'EDIT_TRANSAKSI');
    assert.ok(editAudit);
    assert.match(editAudit.Detail.stringValue, /Nominal: Rp10\.000 → Rp25\.000/);
    assert.match(editAudit.Detail.stringValue, /Ket: "Lama" → "Baru"/);
    assert.equal(editAudit.Actor.stringValue, 'boss@finkas.test');
    assert.equal(editAudit.ActorRole.stringValue, 'superadmin');
    assert.equal(editAudit.TargetId.stringValue, 'TRX-EDIT');

    // 2. HAPUS_TRANSAKSI snapshot detail
    const delRes = await deleteDocument(
      GID,
      { targetCollection: 'transaksi', id: 'TRX-EDIT' },
      { Authorization: 'Bearer test' },
      adminSession
    );
    assert.equal(delRes.status, true);
    const delAudit = auditLogs.find((l) => l.Aksi.stringValue === 'HAPUS_TRANSAKSI');
    assert.ok(delAudit);
    assert.match(delAudit.Detail.stringValue, /Keluar Rp10\.000 · Lama \(ID: TRX-EDIT\)/);
    assert.equal(delAudit.Actor.stringValue, 'bendahara@grup.test');
    assert.equal(delAudit.TargetId.stringValue, 'TRX-EDIT');

    // 3. HAPUS_TRANSAKSI_MASSAL total nominal
    const bulkDelRes = await deleteBulkTransactions(
      GID,
      { ids: ['TRX-B1', 'TRX-B2'] },
      { Authorization: 'Bearer test' },
      adminSession
    );
    assert.equal(bulkDelRes.status, true);
    const bulkAudit = auditLogs.find((l) => l.Aksi.stringValue === 'HAPUS_TRANSAKSI_MASSAL');
    assert.ok(bulkAudit);
    assert.match(bulkAudit.Detail.stringValue, /2 transaksi \(total Rp40\.000\)/);

    // 4. STATUS_ANGGOTA diff without leaking WA digits
    const memberRes = await updateMemberStatus(
      GID,
      { idAnggota: 'ANG-WA', statusAktif: 'Nonaktif', nama: 'Siti Rahma', noWa: '089988776655' },
      { Authorization: 'Bearer test' },
      adminSession
    );
    assert.equal(memberRes.status, true);
    const memberAudit = auditLogs.find((l) => l.Aksi.stringValue === 'STATUS_ANGGOTA');
    assert.ok(memberAudit);
    assert.match(memberAudit.Detail.stringValue, /Status: Aktif → Nonaktif/);
    assert.match(memberAudit.Detail.stringValue, /Nama: Siti → Siti Rahma/);
    assert.match(memberAudit.Detail.stringValue, /WA diperbarui/);
    assert.ok(!memberAudit.Detail.stringValue.includes('089988776655'));
    assert.ok(!memberAudit.Detail.stringValue.includes('0811111111'));
    assert.equal(memberAudit.TargetId.stringValue, 'ANG-WA');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

/* ── Audit log deletion & cleanup ────────────────────────────────── */

test('deleteAuditLogEntry validates id, blocks foreign group, handles missing, and deletes valid entry', async () => {
  const badIds = ['', '../foo', 'foo/bar', 'id with spaces', 'id!@#'];
  for (const badId of badIds) {
    await expectRejected(
      deleteAuditLogEntry(GID, { idLog: badId }, NO_HEADERS),
      `deleteAuditLogEntry bad id: ${badId || '(empty)'}`
    );
  }
  await expectRejected(deleteAuditLogEntry(GID, {}, NO_HEADERS), 'missing idLog');

  const originalFetch = globalThis.fetch;
  const deletedUrls = [];
  const store = new Map([
    ['LOG-OK', { groupId: GID }],
    ['LOG-FOREIGN', { groupId: 'GRP-OTHER' }]
  ]);

  try {
    globalThis.fetch = async (url, options) => {
      const urlStr = String(url);
      if ((!options?.method || options.method === 'GET') && urlStr.includes('/audit_log/')) {
        const id = decodeURIComponent(urlStr.split('/audit_log/')[1].split('?')[0]);
        if (!store.has(id)) return { ok: false, status: 404, text: async () => 'NOT_FOUND' };
        const doc = store.get(id);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            name: `projects/p/databases/(default)/documents/groups/${GID}/audit_log/${id}`,
            fields: {
              ID_Log: { stringValue: id },
              groupId: { stringValue: doc.groupId }
            }
          })
        };
      }
      if (options?.method === 'DELETE') {
        deletedUrls.push(urlStr);
        return { ok: true, status: 200, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };

    await expectRejected(
      deleteAuditLogEntry(GID, { idLog: 'LOG-MISSING' }, { Authorization: 'Bearer test' }),
      'missing audit log'
    );
    await expectRejected(
      deleteAuditLogEntry(GID, { idLog: 'LOG-FOREIGN' }, { Authorization: 'Bearer test' }),
      'foreign group audit log'
    );
    assert.equal(deletedUrls.length, 0);

    const okRes = await deleteAuditLogEntry(GID, { idLog: 'LOG-OK' }, { Authorization: 'Bearer test' });
    assert.equal(okRes.status, true);
    assert.equal(okRes.data.deletedId, 'LOG-OK');
    assert.equal(deletedUrls.length, 1);
    assert.ok(deletedUrls[0].endsWith(`/groups/${GID}/audit_log/LOG-OK`));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('clearAuditLog validates mode, handles empty/older_than_30d/all, and writes BERSIHKAN_AUDIT tombstone', async () => {
  await expectRejected(clearAuditLog(GID, {}, NO_HEADERS), 'missing mode');
  await expectRejected(clearAuditLog(GID, { mode: 'invalid' }, NO_HEADERS), 'invalid mode');

  const originalFetch = globalThis.fetch;
  const oldIso = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000).toISOString();
  const recentIso = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
  const saSession = { role: 'superadmin', email: 'boss@finkas.test' };

  let currentDocs = [];
  let committedDeletes = [];
  let tombstones = [];

  try {
    globalThis.fetch = async (url, options) => {
      const urlStr = String(url);
      if ((!options?.method || options.method === 'GET') && urlStr.includes('/audit_log')) {
        return { ok: true, status: 200, json: async () => ({ documents: currentDocs }) };
      }
      if (options?.method === 'POST' && urlStr.includes(':commit')) {
        const body = JSON.parse(options.body);
        const writes = body.writes || [];
        committedDeletes.push(...writes.map((w) => w.delete));
        return { ok: true, status: 200, json: async () => ({ writeResults: writes.map(() => ({})) }) };
      }
      if (options?.method === 'PATCH' && urlStr.includes('/audit_log/')) {
        tombstones.push(JSON.parse(options.body).fields);
        return { ok: true, status: 200, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };

    // Empty rejection
    currentDocs = [];
    await expectRejected(
      clearAuditLog(GID, { mode: 'all' }, { Authorization: 'Bearer test' }, saSession),
      'empty all cleanup'
    );
    await expectRejected(
      clearAuditLog(GID, { mode: 'older_than_30d' }, { Authorization: 'Bearer test' }, saSession),
      'empty older_than_30d cleanup'
    );
    assert.equal(committedDeletes.length, 0);
    assert.equal(tombstones.length, 0);

    // Seed old, recent, and foreign-group docs
    currentDocs = [
      {
        name: `projects/p/databases/(default)/documents/groups/${GID}/audit_log/OLD-1`,
        fields: { ID_Log: { stringValue: 'OLD-1' }, groupId: { stringValue: GID }, Timestamp: { stringValue: oldIso } }
      },
      {
        name: `projects/p/databases/(default)/documents/groups/${GID}/audit_log/NEW-1`,
        fields: { ID_Log: { stringValue: 'NEW-1' }, groupId: { stringValue: GID }, Timestamp: { stringValue: recentIso } }
      },
      {
        name: `projects/p/databases/(default)/documents/groups/${GID}/audit_log/FOREIGN-1`,
        fields: { ID_Log: { stringValue: 'FOREIGN-1' }, groupId: { stringValue: 'GRP-OTHER' }, Timestamp: { stringValue: oldIso } }
      }
    ];

    const res30d = await clearAuditLog(GID, { mode: 'older_than_30d' }, { Authorization: 'Bearer test' }, saSession);
    assert.equal(res30d.status, true);
    assert.equal(res30d.data.deleted, 1);
    assert.equal(res30d.data.mode, 'older_than_30d');
    assert.deepEqual(committedDeletes, [`projects/p/databases/(default)/documents/groups/${GID}/audit_log/OLD-1`]);
    assert.equal(tombstones.length, 1);
    assert.equal(tombstones[0].Aksi.stringValue, 'BERSIHKAN_AUDIT');
    assert.match(tombstones[0].Detail.stringValue, /1 entri log audit dibersihkan \(lebih dari 30 hari\)/);
    assert.equal(tombstones[0].Actor.stringValue, 'boss@finkas.test');

    // Clear all (foreign doc still excluded)
    committedDeletes = [];
    tombstones = [];
    const resAll = await clearAuditLog(GID, { mode: 'all' }, { Authorization: 'Bearer test' }, saSession);
    assert.equal(resAll.status, true);
    assert.equal(resAll.data.deleted, 2);
    assert.equal(resAll.data.mode, 'all');
    assert.equal(committedDeletes.length, 2);
    assert.ok(committedDeletes.every((name) => !name.endsWith('/FOREIGN-1')));
    assert.equal(tombstones.length, 1);
    assert.equal(tombstones[0].Aksi.stringValue, 'BERSIHKAN_AUDIT');
    assert.match(tombstones[0].Detail.stringValue, /2 entri log audit dibersihkan \(seluruh riwayat\)/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
