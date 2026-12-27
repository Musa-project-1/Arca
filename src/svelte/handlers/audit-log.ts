/**
 * @module handlers/audit-log
 * 3-level "Jejak Transparansi Kas" audit log modal: fetching, filtering,
 * cursor pagination, click-to-inspect transaction receipts, and CSV export.
 */

import { getActiveGroupId, getIsAdminSession, getIsSuperAdmin, getState } from "finkas/core/state";
import { fetchAuditLogApi, deleteAuditLogEntryApi, clearAuditLogApi } from "finkas/core/api";
import { escapeCsvFormula } from "finkas/core/cash-report";
import { isNativeApp, nativeSaveText } from "finkas/core/native-bridge";
import { getInput, htmlElements, closestHtml, revealFileAction, showToast } from "finkas/core/utils";
import { openModal, closeModal, showConfirmDialog } from "../ui/modal";
import { syncAuditLogRows } from "../mount";
import { openReceipt } from "./receipt";
import type { AuditLevel } from "../stores/master.svelte";

type AuditEntry = {
  ID_Log?: string;
  Aksi: string;
  Detail?: string;
  Timestamp: string;
  Actor?: string;
  TargetId?: string;
  Kategori?: string;
};

type ResolvedAuditLevel = 'member' | 'group_admin' | 'superadmin';

const AUDIT_PAGE_LIMIT = 50;
const TRX_ID_RE = /\b(TRX-[A-Za-z0-9_-]+)\b/;

const TONE_COLOR = { accent: 'var(--accent-strong)', warning: 'var(--warning)', danger: 'var(--danger)', neutral: 'var(--text-muted)' };
const AUDIT_SPECS = [
  ['LOGIN_ADMIN', 'Login Admin', 'accent', 'akses', 'ph-sign-in'], ['LOGIN_GAGAL', 'Login Gagal', 'danger', 'akses', 'ph-shield-warning'],
  ['LOGIN_SUPERADMIN_GOOGLE', 'Login Google', 'accent', 'akses', 'ph-google-logo'],
  ['LOGIN_GOOGLE_DITOLAK', 'Google Ditolak', 'danger', 'akses', 'ph-shield-warning'],
  ['LOGOUT_ADMIN', 'Logout', 'neutral', 'akses', 'ph-sign-out'],
  ['PIN_BENAR', 'PIN Benar', 'neutral', 'akses', 'ph-lock-open'], ['PIN_SALAH', 'PIN Salah', 'danger', 'akses', 'ph-warning-circle'],
  ['PIN_TIDAK_DISETEL', 'Tanpa PIN', 'warning', 'akses', 'ph-key'], ['TAMBAH_TRANSAKSI', 'Tambah Transaksi', 'accent', 'transaksi', 'ph-plus-circle'],
  ['TAMBAH_IURAN_MASSAL', 'Iuran Massal', 'accent', 'transaksi', 'ph-users-three'], ['EDIT_TRANSAKSI', 'Edit Transaksi', 'warning', 'transaksi', 'ph-pencil-simple'],
  ['HAPUS_TRANSAKSI', 'Hapus Transaksi', 'danger', 'transaksi', 'ph-trash'],
  ['HAPUS_TRANSAKSI_MASSAL', 'Hapus Massal', 'danger', 'transaksi', 'ph-trash'],
  ['UPLOAD_BUKTI', 'Unggah Bukti', 'accent', 'transaksi', 'ph-paperclip'],
  ['HAPUS_BUKTI', 'Hapus Bukti', 'danger', 'transaksi', 'ph-paperclip'],
  ['DUPLIKAT_DITOLAK', 'Duplikat Ditolak', 'danger', 'transaksi', 'ph-copy-simple'],
  ['OFFLINE_SYNC', 'Sinkron Offline', 'neutral', 'transaksi', 'ph-cloud-check'], ['TAMBAH_ANGGOTA', 'Tambah Anggota', 'accent', 'master', 'ph-user-plus'],
  ['HAPUS_ANGGOTA', 'Hapus Anggota', 'danger', 'master', 'ph-user-minus'], ['STATUS_ANGGOTA', 'Status Anggota', 'warning', 'master', 'ph-user-switch'],
  ['TAMBAH_KATEGORI', 'Tambah Kategori', 'accent', 'master', 'ph-tag'], ['HAPUS_KATEGORI', 'Hapus Kategori', 'danger', 'master', 'ph-tag-simple'],
  ['TAMBAH_BULAN_LIBUR', 'Bulan Libur +', 'warning', 'master', 'ph-calendar-x'], ['HAPUS_BULAN_LIBUR', 'Bulan Libur -', 'warning', 'master', 'ph-calendar-check'],
  ['UBAH_AWAL_KAS', 'Awal Kas', 'warning', 'master', 'ph-calendar'], ['UBAH_NOMINAL_KAS', 'Nominal Kas', 'warning', 'master', 'ph-coins'],
  ['UBAH_REKENING_KAS', 'Rekening Kas', 'warning', 'master', 'ph-bank'],
  ['BACKUP_DATABASE', 'Backup', 'neutral', 'grup', 'ph-download-simple'], ['RESTORE_DATABASE', 'Restore', 'warning', 'grup', 'ph-upload-simple'],
  ['BERSIHKAN_AUDIT', 'Bersihkan Audit', 'warning', 'grup', 'ph-broom'],
  ['BUAT_GRUP', 'Buat Grup', 'accent', 'grup', 'ph-buildings'], ['HAPUS_GRUP', 'Hapus Grup', 'danger', 'grup', 'ph-trash'],
  ['UBAH_NAMA', 'Ubah Nama', 'warning', 'grup', 'ph-pencil'], ['UBAH_PIN', 'Ubah PIN', 'warning', 'akses', 'ph-password'],
  ['UBAH_KREDENSIAL_ADMIN', 'Ubah Admin', 'warning', 'akses', 'ph-user-gear'], ['TAMBAH_SUPERADMIN', 'Super Admin +', 'accent', 'akses', 'ph-crown'],
  ['HAPUS_SUPERADMIN', 'Super Admin -', 'danger', 'akses', 'ph-crown']
] as const;

/** Human-readable labels, semantic tones, and category groups for audit actions. */
export const AUDIT_ACTION_LABELS: Record<string, { label: string; tone: keyof typeof TONE_COLOR; cat: string; icon: string; color: string }> = Object.assign(
  Object.create(null),
  Object.fromEntries(
    AUDIT_SPECS.map(([key, label, tone, cat, icon]) => [key, { label, tone, cat, icon, color: TONE_COLOR[tone] }])
  )
);

const LEVEL_COPY: Record<ResolvedAuditLevel, {
  title: string;
  badge: string;
  badgeIcon: string;
  badgeClass: string;
  subtitle: string;
  footer: string;
  footerIcon: string;
  masterLabel: string;
  visibleCats: Set<string>;
}> = {
  member: {
    title: 'Aktivitas Kas',
    badge: 'TRANSPARANSI',
    badgeIcon: 'ph-fill ph-eye',
    badgeClass: 'is-member',
    subtitle: 'Catatan terbuka perubahan transaksi & aturan kas grup',
    footer: 'Jejak transparansi kas grup · Tanpa data keamanan/IP',
    footerIcon: 'ph-fill ph-eye',
    masterLabel: 'Aturan Kas',
    visibleCats: new Set(['all', 'transaksi', 'master'])
  },
  group_admin: {
    title: 'Aktivitas Kas & Master',
    badge: 'BENDAHARA',
    badgeIcon: 'ph-fill ph-shield-check',
    badgeClass: 'is-admin',
    subtitle: 'Rekaman perubahan transaksi, data master & backup grup',
    footer: 'Jejak operasional bendahara · Data keamanan eksklusif Super Admin',
    footerIcon: 'ph-fill ph-shield-check',
    masterLabel: 'Data Master',
    visibleCats: new Set(['all', 'transaksi', 'master', 'grup'])
  },
  superadmin: {
    title: 'Log Aktivitas Admin',
    badge: 'SUPERADMIN',
    badgeIcon: 'ph-fill ph-crown',
    badgeClass: 'is-super',
    subtitle: 'Jejak audit lengkap transaksi, master, backup & keamanan akses',
    footer: 'Akses penuh Super Admin · Termasuk log keamanan & IP',
    footerIcon: 'ph-fill ph-lock-key',
    masterLabel: 'Data Master',
    visibleCats: new Set(['all', 'transaksi', 'master', 'akses', 'grup'])
  }
};

const getAuditActionMeta = (aksi: string) =>
  Object.hasOwn(AUDIT_ACTION_LABELS, aksi) ? AUDIT_ACTION_LABELS[aksi] : undefined;

const resolveFallbackLevel = (): ResolvedAuditLevel => {
  if (getIsSuperAdmin()) return 'superadmin';
  if (getIsAdminSession()) return 'group_admin';
  return 'member';
};

const normalizeLevel = (raw?: string): ResolvedAuditLevel => {
  if (raw === 'member' || raw === 'group_admin' || raw === 'superadmin') return raw;
  return resolveFallbackLevel();
};

let cachedAuditLog: AuditEntry[] = [];
let auditFilterCat = 'all';
let auditSearchQuery = '';
let auditBound = false;
let auditRequest = 0;
let auditLevel: ResolvedAuditLevel = 'member';
let auditHasMore = false;
let auditNextBefore = '';
let auditLoadingMore = false;

const entryDedupeKey = (entry: AuditEntry) => {
  if (entry.ID_Log) return `id:${entry.ID_Log}`;
  return `raw:${entry.Timestamp}|${entry.Aksi}|${entry.Detail || ''}`;
};

const extractTargetTrxId = (entry: AuditEntry): string => {
  const rawTarget = String(entry.TargetId || '').trim();
  if (rawTarget.startsWith('TRX-')) return rawTarget;
  const match = String(entry.Detail || '').match(TRX_ID_RE);
  return match ? match[1] : '';
};

const formatAuditDate = (ts: string) =>
  new Date(ts).toLocaleString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

const formatAuditCsvTime = (ts: string) => {
  const d = new Date(ts);
  if (!Number.isFinite(d.getTime())) return String(ts || '');
  return d.toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
};

const updateAuditCount = (shown: number, total: number) => {
  const el = document.getElementById('audit-log-count');
  if (el) el.textContent = shown === total ? `${total} entri` : `${shown} / ${total} entri`;
};

const setAuditFilterChip = (cat: string | undefined) => {
  auditFilterCat = cat || 'all';
  htmlElements('#audit-filter-chips [data-audit-cat]').forEach((chip) => {
    const active = chip.dataset.auditCat === auditFilterCat;
    chip.classList.toggle('active', active);
    chip.setAttribute('aria-selected', String(active));
  });
};

const applyAuditLevelUI = (level: ResolvedAuditLevel) => {
  auditLevel = level;
  const copy = LEVEL_COPY[level];

  const titleEl = document.getElementById('modal-audit-log-title');
  if (titleEl) titleEl.textContent = copy.title;

  const badgeEl = document.querySelector('#modal-audit-log .audit-super-badge');
  if (badgeEl) {
    badgeEl.classList.remove('is-member', 'is-admin', 'is-super');
    badgeEl.classList.add(copy.badgeClass);
    badgeEl.innerHTML = `<i class="${copy.badgeIcon}" aria-hidden="true"></i> ${copy.badge}`;
  }

  const subtitleEl = document.querySelector('#modal-audit-log .audit-subtitle');
  if (subtitleEl) subtitleEl.textContent = copy.subtitle;

  const footerEl = document.querySelector('#modal-audit-log .audit-footer-hint');
  if (footerEl) {
    footerEl.innerHTML = `<i class="${copy.footerIcon}" aria-hidden="true"></i> ${copy.footer}`;
  }

  htmlElements('#audit-filter-chips [data-audit-cat]').forEach((chip) => {
    const cat = chip.dataset.auditCat || '';
    const visible = copy.visibleCats.has(cat);
    chip.hidden = !visible;
    chip.style.display = visible ? '' : 'none';
    if (cat === 'master') chip.textContent = copy.masterLabel;
  });

  if (!copy.visibleCats.has(auditFilterCat)) {
    setAuditFilterChip('all');
  }

  const clearBar = document.getElementById('audit-clear-bar');
  if (clearBar) {
    clearBar.hidden = !(level === 'superadmin' && getIsSuperAdmin());
  }
};

const guardAuditGroup = (shouldClose = false) => {
  if (getActiveGroupId()) return true;
  if (shouldClose) closeModal('modal-audit-log');
  showToast('Pilih grup kas terlebih dahulu untuk melihat aktivitas.', 'error');
  return false;
};

const getFilteredEntries = () => {
  const q = auditSearchQuery.trim().toLowerCase();
  const visibleCats = LEVEL_COPY[auditLevel].visibleCats;
  return cachedAuditLog.filter((entry) => {
    const meta = getAuditActionMeta(entry.Aksi) || { label: entry.Aksi, cat: entry.Kategori || 'grup' };
    if (!visibleCats.has(meta.cat)) return false;
    if (auditFilterCat !== 'all' && meta.cat !== auditFilterCat) return false;
    if (!q) return true;
    const actor = entry.Actor || '';
    const targetId = extractTargetTrxId(entry);
    return `${meta.label} ${entry.Aksi || ''} ${entry.Detail || ''} ${actor} ${targetId} ${formatAuditDate(entry.Timestamp)}`.toLowerCase().includes(q);
  });
};

const updateLoadMoreButton = () => {
  const btn = document.getElementById('btn-audit-load-more') as HTMLButtonElement | null;
  if (!btn) return;
  btn.hidden = !auditHasMore;
  btn.disabled = auditLoadingMore;
  btn.classList.toggle('is-loading', auditLoadingMore);
  const label = btn.querySelector('span');
  if (label) label.textContent = auditLoadingMore ? 'Memuat...' : 'Muat Lebih Banyak';
};

const paintAuditLogRows = () => {
  const tbody = document.getElementById('audit-log-tbody');
  if (!tbody) return;
  const existingTrxIds = new Set(
    (getState().transaksi || [])
      .map((t) => String(t?.ID_Transaksi || '').trim())
      .filter(Boolean)
  );
  const filtered = getFilteredEntries();
  const rows = filtered.map((entry, index) => {
    const meta = getAuditActionMeta(entry.Aksi) || { label: entry.Aksi || 'AKSI', tone: 'neutral', icon: 'ph-activity' };
    const targetTrxId = extractTargetTrxId(entry);
    const canOpenTrx = Boolean(targetTrxId && existingTrxIds.has(targetTrxId));
    const trxDeleted = Boolean(targetTrxId && !canOpenTrx);
    return {
      key: entry.ID_Log || `${index}-${entry.Timestamp}-${entry.Aksi}`,
      idLog: String(entry.ID_Log || ''),
      timestampText: formatAuditDate(entry.Timestamp),
      label: meta.label,
      tone: meta.tone,
      icon: meta.icon,
      detail: String(entry.Detail || ''),
      actor: String(entry.Actor || '').trim(),
      targetTrxId,
      canOpenTrx,
      trxDeleted
    };
  });
  updateAuditCount(rows.length, cachedAuditLog.length);
  updateLoadMoreButton();
  syncAuditLogRows({
    status: 'ready',
    totalCount: cachedAuditLog.length,
    rows,
    level: auditLevel as AuditLevel,
    hasMore: auditHasMore,
    loadingMore: auditLoadingMore
  });
};

const ensureAuditLogBound = () => {
  if (auditBound) return;
  auditBound = true;
  window.addEventListener('finkas:group-changed', () => {
    auditRequest++;
    cachedAuditLog = [];
    auditHasMore = false;
    auditNextBefore = '';
    auditLoadingMore = false;
    updateAuditCount(0, 0);
    updateLoadMoreButton();
    const refreshBtn = (document.getElementById('btn-refresh-audit-log') as HTMLButtonElement | null);
    if (refreshBtn) { refreshBtn.disabled = false; refreshBtn.classList.remove('is-loading'); }
  });
  document.getElementById('search-audit-log')?.addEventListener('input', (e: Event) => {
    auditSearchQuery = (e.currentTarget as HTMLInputElement).value || '';
    paintAuditLogRows();
  });
  document.getElementById('audit-filter-chips')?.addEventListener('click', (e: Event) => {
    const btn = closestHtml(e.target, '[data-audit-cat]');
    if (!btn || btn.hidden) return;
    setAuditFilterChip(btn.dataset.auditCat);
    paintAuditLogRows();
  });
};

/** Close the audit log modal and open the receipt for the referenced transaction. */
export const openAuditTransaction = (idTrx: string) => {
  const id = String(idTrx || '').trim();
  if (!id) return;
  closeModal('modal-audit-log');
  openReceipt(id);
};

/** Fetch and render the first page of audit log rows for the active group. */
export const renderAuditLogList = async () => {
  if (!document.getElementById('audit-log-tbody')) return;
  if (!guardAuditGroup(true)) return;
  ensureAuditLogBound();
  applyAuditLevelUI(resolveFallbackLevel());
  const request = ++auditRequest;
  auditHasMore = false;
  auditNextBefore = '';
  auditLoadingMore = false;
  updateLoadMoreButton();
  syncAuditLogRows({ status: 'loading', totalCount: cachedAuditLog.length, rows: [], level: auditLevel, hasMore: false, loadingMore: false });
  const refreshBtn = (document.getElementById('btn-refresh-audit-log') as HTMLButtonElement | null);
  if (refreshBtn) { refreshBtn.disabled = true; refreshBtn.classList.add('is-loading'); }
  try {
    const res = await fetchAuditLogApi(undefined, { limit: AUDIT_PAGE_LIMIT });
    if (request !== auditRequest) return;
    if (!res || !res.status) {
      cachedAuditLog = [];
      auditHasMore = false;
      auditNextBefore = '';
      updateAuditCount(0, 0);
      updateLoadMoreButton();
      syncAuditLogRows({ status: 'error', errorMessage: res?.message || 'Gagal memuat log.', totalCount: 0, rows: [], level: auditLevel, hasMore: false, loadingMore: false });
      return;
    }
    applyAuditLevelUI(normalizeLevel(res.data?.level));
    cachedAuditLog = (res.data?.log || []) as AuditEntry[];
    auditHasMore = Boolean(res.data?.hasMore);
    auditNextBefore = String(res.data?.nextBefore || '');
    paintAuditLogRows();
  } finally {
    if (refreshBtn && request === auditRequest) { refreshBtn.disabled = false; refreshBtn.classList.remove('is-loading'); }
  }
};

/** Fetch and append the next page of audit log entries using cursor pagination. */
export const loadMoreAuditLog = async () => {
  if (auditLoadingMore || !auditHasMore || !auditNextBefore) return;
  if (!guardAuditGroup(true)) return;
  ensureAuditLogBound();
  const request = ++auditRequest;
  auditLoadingMore = true;
  paintAuditLogRows();
  try {
    const res = await fetchAuditLogApi(undefined, { limit: AUDIT_PAGE_LIMIT, before: auditNextBefore });
    if (request !== auditRequest) return;
    if (!res || !res.status) {
      showToast(res?.message || 'Gagal memuat aktivitas sebelumnya.', 'error');
      return;
    }
    if (res.data?.level) applyAuditLevelUI(normalizeLevel(res.data.level));
    const seen = new Set(cachedAuditLog.map(entryDedupeKey));
    const incoming = (res.data?.log || []) as AuditEntry[];
    for (const entry of incoming) {
      const key = entryDedupeKey(entry);
      if (!seen.has(key)) {
        seen.add(key);
        cachedAuditLog.push(entry);
      }
    }
    auditHasMore = Boolean(res.data?.hasMore);
    auditNextBefore = String(res.data?.nextBefore || '');
    paintAuditLogRows();
  } finally {
    if (request === auditRequest) {
      auditLoadingMore = false;
      updateLoadMoreButton();
      if (cachedAuditLog.length) paintAuditLogRows();
    }
  }
};

/** Export currently filtered audit log entries as a UTF-8 BOM semicolon-delimited CSV. */
export const exportAuditLogCsv = async () => {
  const rows = getFilteredEntries();
  if (!rows.length) {
    showToast('Tidak ada data aktivitas untuk diekspor.', 'warning');
    return;
  }
  const lines: string[] = [
    ['Waktu (WIB)', 'Kategori', 'Aksi', 'Pelaku', 'ID Referensi', 'Detail'].map((h) => escapeCsvFormula(h)).join(';')
  ];
  for (const entry of rows) {
    const meta = getAuditActionMeta(entry.Aksi);
    const cat = meta?.cat || entry.Kategori || 'grup';
    const actionLabel = meta?.label || entry.Aksi || 'AKSI';
    const targetRef = String(entry.TargetId || extractTargetTrxId(entry) || '');
    lines.push([
      escapeCsvFormula(formatAuditCsvTime(entry.Timestamp)),
      escapeCsvFormula(cat),
      escapeCsvFormula(actionLabel),
      escapeCsvFormula(entry.Actor || ''),
      escapeCsvFormula(targetRef),
      escapeCsvFormula(entry.Detail || '')
    ].join(';'));
  }
  const csvContent = `\uFEFF${lines.join('\r\n')}\r\n`;
  const gid = getActiveGroupId() || 'grup';
  const dateStamp = new Date().toISOString().slice(0, 10);
  const filename = `Finkas_Audit_${gid}_${dateStamp}.csv`;
  const mimeType = 'text/csv;charset=utf-8';
  let savedPath: string | undefined;

  if (isNativeApp()) {
    try {
      const result = await nativeSaveText(filename, csvContent, mimeType);
      if (!result.saved) return;
      savedPath = result.path ?? undefined;
    } catch {
      showToast('Gagal menyimpan file CSV audit.', 'error');
      return;
    }
  } else if (typeof document !== 'undefined' && document.createElement) {
    const blob = new Blob([csvContent], { type: mimeType });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(link.href);
  }

  showToast(`CSV audit diekspor (${rows.length} baris).`, 'success', revealFileAction(savedPath));
};

let auditMutationInFlight = false;

/** Delete a single audit log entry after Super Admin confirmation. */
export const deleteAuditLogEntry = (idLog: string, label: string) => {
  if (!getIsSuperAdmin()) {
    showToast('Hanya Super Admin yang dapat menghapus log audit.', 'error');
    return;
  }
  if (auditMutationInFlight) {
    showToast('Penghapusan log audit sedang diproses. Tunggu sebentar.', 'warning');
    return;
  }
  const cleanId = String(idLog || '').trim();
  const targetGroupId = getActiveGroupId();
  if (!cleanId || !targetGroupId) return;

  const entryLabel = String(label || 'entri ini').trim();
  showConfirmDialog({
    title: 'Hapus Entri Log Audit?',
    message: `Entri "${entryLabel}" akan dihapus permanen dari log audit grup ini. Tindakan tidak dapat dibatalkan.`,
    icon: 'ph-fill ph-trash',
    badgeClass: 'is-danger',
    confirmText: 'Ya, Hapus Entri',
    confirmClass: 'btn-danger-solid',
    onConfirm: async () => {
      if (auditMutationInFlight) return;
      if (getActiveGroupId() !== targetGroupId) {
        showToast('Grup kas telah berganti. Operasi dibatalkan.', 'warning');
        return;
      }
      auditMutationInFlight = true;
      try {
        const res = await deleteAuditLogEntryApi(cleanId, targetGroupId);
        if (getActiveGroupId() !== targetGroupId) return;
        if (!res || !res.status) {
          showToast(res?.message || 'Gagal menghapus entri log audit.', 'error');
          return;
        }
        cachedAuditLog = cachedAuditLog.filter((e) => String(e.ID_Log || '') !== cleanId);
        paintAuditLogRows();
        showToast('Entri log audit berhasil dihapus.', 'success');
      } finally {
        auditMutationInFlight = false;
      }
    }
  });
};

/** Clear audit log entries (older than 30 days or all) after Super Admin confirmation. */
export const clearAuditLog = (mode: 'all' | 'older_than_30d') => {
  if (!getIsSuperAdmin()) {
    showToast('Hanya Super Admin yang dapat membersihkan log audit.', 'error');
    return;
  }
  if (auditMutationInFlight) {
    showToast('Pembersihan log audit sedang diproses. Tunggu sebentar.', 'warning');
    return;
  }
  const targetGroupId = getActiveGroupId();
  if (!targetGroupId) {
    showToast('Pilih grup kas terlebih dahulu.', 'error');
    return;
  }

  const isOlder = mode === 'older_than_30d';
  const scopeText = isOlder ? 'log audit yang lebih lama dari 30 hari' : 'seluruh riwayat log audit grup ini';
  showConfirmDialog({
    title: 'Bersihkan Log Audit?',
    message: `Tindakan ini akan menghapus permanen ${scopeText}. 1 catatan BERSIHKAN_AUDIT tetap disimpan demi transparansi.`,
    icon: 'ph-fill ph-broom',
    badgeClass: 'is-danger',
    confirmText: isOlder ? 'Hapus > 30 Hari' : 'Bersihkan Semua',
    confirmClass: 'btn-danger-solid',
    onConfirm: async () => {
      if (auditMutationInFlight) return;
      if (getActiveGroupId() !== targetGroupId) {
        showToast('Grup kas telah berganti. Operasi dibatalkan.', 'warning');
        return;
      }
      auditMutationInFlight = true;
      try {
        const res = await clearAuditLogApi(mode, targetGroupId);
        if (getActiveGroupId() !== targetGroupId) return;
        if (!res || !res.status) {
          showToast(res?.message || 'Gagal membersihkan log audit.', 'error');
          return;
        }
        await renderAuditLogList();
        const deletedCount = Number(res.data?.deleted || 0);
        showToast(
          deletedCount > 0 ? `Log audit dibersihkan (${deletedCount} entri dihapus).` : 'Log audit berhasil dibersihkan.',
          'success'
        );
      } finally {
        auditMutationInFlight = false;
      }
    }
  });
};

/** Open the 3-level Activity Audit Log modal for the active group. */
export const openAuditLogModal = () => {
  if (!guardAuditGroup(false)) return;
  auditSearchQuery = '';
  const searchEl = getInput('search-audit-log');
  if (searchEl) searchEl.value = '';
  applyAuditLevelUI(resolveFallbackLevel());
  setAuditFilterChip('all');
  openModal('modal-audit-log');
  renderAuditLogList();
};
