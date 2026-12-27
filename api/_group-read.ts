/**
 * Read operations for a single group's data.
 */
import type { FirestoreDoc, FirestoreHeaders, GroupSettings } from '../src/types/finkas.d.ts';
import { resolveMonthlyFee } from '../src/svelte/core/config.ts';
import { FIRESTORE_BASE, decodeFields, fsGet, fsListAll } from './_sa.ts';
import {
  AUDIT_COLLECTION,
  MEMBERS_COLLECTION,
  CATEGORIES_COLLECTION,
  TRANSACTIONS_COLLECTION,
  col,
  settingsDoc
} from './_store.ts';

const byTimestampDesc = (a: {Timestamp?: string}, b: {Timestamp?: string}) => {
  const tb = new Date(b.Timestamp || 0).getTime();
  const ta = new Date(a.Timestamp || 0).getTime();
  return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
};

const fieldsOf = (docs: Array<{name: string, fields: Record<string, any>}>) => docs.map((doc) => doc.fields || {});

const sanitizeMemberForViewer = (doc: Record<string, any>) => {
  const { Nomor_WA: _omitWa, ...safe } = doc;
  return safe;
};

const sanitizeTransactionForViewer = (doc: Record<string, any>) => {
  const { operationId: _omitOpId, ...safe } = doc;
  return safe;
};

/** Load only the transactions collection for one group.
 * Used by write handlers for duplicate checking without reading other collections. */
export async function readTransactions(gid: string, headers: FirestoreHeaders): Promise<Array<Record<string, any>>> {
  const docs = await fsListAll(col(gid, TRANSACTIONS_COLLECTION), headers);
  return fieldsOf(docs);
}

interface GroupData {
  anggota: Record<string, any>[];
  kategori: Record<string, any>[];
  transaksi: Record<string, any>[];
  updatedAt?: string;
  settings: GroupSettings;
}

/** Load the full dataset for one group, omitting private fields for non-admin viewers. */
export async function readGroupData(
  gid: string,
  headers: FirestoreHeaders,
  options: { includePrivate?: boolean } = {}
): Promise<GroupData> {
  const includePrivate = Boolean(options?.includePrivate);
  const [memberDocs, categoryDocs, transactionDocs, settings] = await Promise.all([
    fsListAll(col(gid, MEMBERS_COLLECTION), headers),
    fsListAll(col(gid, CATEGORIES_COLLECTION), headers),
    fsListAll(col(gid, TRANSACTIONS_COLLECTION), headers),
    fsGet(settingsDoc(gid), headers)
  ]);

  const rawMembers = fieldsOf(memberDocs);
  const rawTransactions = fieldsOf(transactionDocs).sort(byTimestampDesc);

  return {
    anggota: includePrivate ? rawMembers : rawMembers.map(sanitizeMemberForViewer),
    kategori: fieldsOf(categoryDocs),
    transaksi: includePrivate ? rawTransactions : rawTransactions.map(sanitizeTransactionForViewer),
    settings: {
      skippedMonths: settings?.skippedMonths || [],
      kasStart: settings?.kasStart || '',
      monthlyFee: resolveMonthlyFee(settings?.monthlyFee),
      ...(settings?.paymentAccount ? { paymentAccount: settings.paymentAccount } : {})
    }
  };
}

export type AuditViewLevel = 'member' | 'group_admin' | 'superadmin';

/** Financial & kas-rule actions visible to members in "Jejak Transparansi Kas". */
export const MEMBER_VISIBLE_AUDIT_ACTIONS = new Set([
  'TAMBAH_TRANSAKSI',
  'TAMBAH_IURAN_MASSAL',
  'EDIT_TRANSAKSI',
  'HAPUS_TRANSAKSI',
  'HAPUS_TRANSAKSI_MASSAL',
  'UPLOAD_BUKTI',
  'HAPUS_BUKTI',
  'UBAH_NOMINAL_KAS',
  'UBAH_AWAL_KAS',
  'TAMBAH_BULAN_LIBUR',
  'HAPUS_BULAN_LIBUR',
  'UBAH_REKENING_KAS',
  'RESTORE_DATABASE',
  'BERSIHKAN_AUDIT'
]);

/** Actions visible to group admins (member-visible plus master data & ops). */
export const ADMIN_VISIBLE_AUDIT_ACTIONS = new Set([
  ...MEMBER_VISIBLE_AUDIT_ACTIONS,
  'TAMBAH_ANGGOTA',
  'STATUS_ANGGOTA',
  'HAPUS_ANGGOTA',
  'TAMBAH_KATEGORI',
  'HAPUS_KATEGORI',
  'OFFLINE_SYNC',
  'BACKUP_DATABASE',
  'UBAH_NAMA',
  'BUAT_GRUP'
]);

/** Defense-in-depth PII scrubbing for non-superadmin audit details:
 * preserves financial context (amounts, descriptions, periods) while redacting
 * accidental email addresses, IPv4 addresses, or Indonesian mobile phone numbers. */
const scrubAuditDetailPii = (detail: string): string =>
  detail
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[email disembunyikan]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[ip disembunyikan]')
    .replace(/(?:^|[\s(:])(?:\+62|62|0)8\d{7,11}\b/g, (m) => `${m[0] === '+' || /\d/.test(m[0]) ? '' : m[0]}[nomor disembunyikan]`);

/** Redact actor identity fields and scrub accidental PII according to the caller's visibility tier. */
export function sanitizeAuditEntryForLevel(
  entry: Record<string, any>,
  level: AuditViewLevel
): Record<string, any> {
  const rawDetail = String(entry.Detail || '');
  const safe: Record<string, any> = {
    ID_Log: entry.ID_Log || '',
    groupId: entry.groupId || '',
    Timestamp: entry.Timestamp || '',
    Aksi: entry.Aksi || '',
    Detail: level === 'superadmin' ? rawDetail : scrubAuditDetailPii(rawDetail)
  };
  if (entry.TargetId) {
    safe.TargetId = entry.TargetId;
  }

  if (level === 'superadmin') {
    safe.Actor = entry.Actor || '';
    safe.ActorRole = entry.ActorRole || '';
    return safe;
  }

  if (level === 'group_admin') {
    const rawActor = String(entry.Actor || '').trim();
    const rawRole = String(entry.ActorRole || '').trim();
    if (rawRole === 'superadmin' || rawActor.includes('@')) {
      safe.Actor = 'Super Admin';
      safe.ActorRole = 'superadmin';
    } else if (rawRole === 'group_admin' || rawActor) {
      safe.Actor = 'Admin Grup';
      safe.ActorRole = 'group_admin';
    } else {
      safe.Actor = 'Pengurus';
      safe.ActorRole = '';
    }
    return safe;
  }

  // member: never expose admin/superadmin identities or emails
  safe.Actor = 'Pengurus';
  safe.ActorRole = '';
  return safe;
}

const byTimestampAndIdDesc = (a: Record<string, any>, b: Record<string, any>): number => {
  const tsCmp = byTimestampDesc(a, b);
  if (tsCmp !== 0) return tsCmp;
  const idA = String(a.ID_Log || '');
  const idB = String(b.ID_Log || '');
  return idA === idB ? 0 : (idA < idB ? 1 : -1);
};

const parseAuditCursor = (raw: string): { beforeIso: string; beforeMs: number; beforeId: string } | null => {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const pipe = trimmed.indexOf('|');
  const beforeIso = pipe >= 0 ? trimmed.slice(0, pipe).trim() : trimmed;
  const beforeId = pipe >= 0 ? trimmed.slice(pipe + 1).trim() : '';
  const beforeMs = Date.parse(beforeIso);
  if (Number.isNaN(beforeMs)) return null;
  return { beforeIso, beforeMs, beforeId };
};

const formatAuditCursor = (ts: unknown, idLog: unknown): string => {
  const t = String(ts || '').trim();
  if (!t) return '';
  const id = String(idLog || '').trim();
  return id ? `${t}|${id}` : t;
};

const isStrictlyBeforeCursor = (
  entry: Record<string, any>,
  cursor: { beforeIso: string; beforeMs: number; beforeId: string }
): boolean => {
  const raw = String(entry.Timestamp || '');
  if (!raw) return false;
  const ms = Date.parse(raw);
  if (Number.isFinite(ms)) {
    if (ms !== cursor.beforeMs) return ms < cursor.beforeMs;
  } else if (raw !== cursor.beforeIso) {
    return raw < cursor.beforeIso;
  }
  if (raw !== cursor.beforeIso) return raw < cursor.beforeIso;
  if (cursor.beforeId) {
    return String(entry.ID_Log || '') < cursor.beforeId;
  }
  return false;
};

/** Load a filtered, sanitized, cursor-paginated page of audit log entries. */
export async function readAuditLogPage(
  gid: string,
  headers: FirestoreHeaders,
  opts?: { limit?: number; before?: string; level?: AuditViewLevel }
): Promise<{ entries: Array<Record<string, any>>; hasMore: boolean; nextBefore: string }> {
  const level: AuditViewLevel = opts?.level || 'superadmin';
  const rawLimit = typeof opts?.limit === 'number' && Number.isFinite(opts.limit)
    ? Math.floor(opts.limit)
    : 100;
  const limit = Math.min(Math.max(1, rawLimit), 100);
  const cursor = typeof opts?.before === 'string' ? parseAuditCursor(opts.before) : null;

  const allowedSet = level === 'member'
    ? MEMBER_VISIBLE_AUDIT_ACTIONS
    : (level === 'group_admin' ? ADMIN_VISIBLE_AUDIT_ACTIONS : null);

  const matches = (entry: Record<string, any>) => {
    if (entry.groupId && entry.groupId !== gid) return false;
    if (allowedSet && !allowedSet.has(String(entry.Aksi || ''))) return false;
    if (cursor && !isStrictlyBeforeCursor(entry, cursor)) return false;
    return true;
  };

  const colPath = col(gid, AUDIT_COLLECTION);
  const entries: Array<Record<string, any>> = [];
  let pageToken = '';
  let fallback = false;
  let hitPageCap = false;
  let oldestScanned: Record<string, any> | null = null;

  for (let page = 0; page < 10; page += 1) {
    const query = `?pageSize=100&orderBy=${encodeURIComponent('Timestamp desc')}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
    const res = await fetch(`${FIRESTORE_BASE}/${colPath}${query}`, {
      headers,
      signal: AbortSignal.timeout(10_000)
    });
    if (page === 0 && (res.status === 404 || res.status === 501)) {
      fallback = true;
      break;
    }
    if (!res.ok) {
      throw new Error(`Gagal membaca riwayat audit (${res.status}).`);
    }
    const json = await res.json();
    for (const doc of (json.documents || []) as FirestoreDoc[]) {
      const fields = decodeFields(doc.fields);
      if (!fields.ID_Log && doc.name) {
        fields.ID_Log = doc.name.slice(doc.name.lastIndexOf('/') + 1);
      }
      if (fields.Timestamp && (!oldestScanned || byTimestampAndIdDesc(fields, oldestScanned) > 0)) {
        oldestScanned = fields;
      }
      if (matches(fields)) {
        entries.push(fields);
      }
    }
    pageToken = json.nextPageToken || '';
    if (!pageToken || entries.length > limit) break;
    if (page === 9 && pageToken) {
      hitPageCap = true;
    }
  }

  let filtered: Array<Record<string, any>>;
  if (fallback) {
    const docs = await fsListAll(colPath, headers, 3, true);
    filtered = docs
      .map((doc) => {
        const fields = doc.fields || {};
        if (!fields.ID_Log && doc.name) {
          fields.ID_Log = doc.name.slice(doc.name.lastIndexOf('/') + 1);
        }
        return fields;
      })
      .filter(matches)
      .sort(byTimestampAndIdDesc);
  } else {
    filtered = entries.sort(byTimestampAndIdDesc);
  }

  const hasMore = filtered.length > limit || hitPageCap;
  const page = filtered.slice(0, limit).map((e) => sanitizeAuditEntryForLevel(e, level));
  let nextBefore = '';
  if (hasMore) {
    if (filtered.length > limit && page.length > 0) {
      const last = page[page.length - 1];
      nextBefore = formatAuditCursor(last.Timestamp, last.ID_Log);
    } else if (hitPageCap && oldestScanned) {
      nextBefore = formatAuditCursor(oldestScanned.Timestamp, oldestScanned.ID_Log);
    }
  }
  return { entries: page, hasMore, nextBefore };
}

/** Load the newest 100 audit trail entries for one group, newest first. */
export async function readAuditLog(gid: string, headers: FirestoreHeaders): Promise<Array<Record<string, any>>> {
  const { entries } = await readAuditLogPage(gid, headers, { limit: 100, level: 'superadmin' });
  return entries;
}
