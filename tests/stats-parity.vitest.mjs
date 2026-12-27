import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeStatsViewModel } from '../src/svelte/stores/stats-model.ts';
import { escapeCsvFormula, buildMonthlyCashReport } from '../src/svelte/core/cash-report.ts';

test('F-11: stats-model uses Asia/Jakarta WIB boundaries and rejects years outside 2000..2100', () => {
  const state = {
    anggota: [],
    kategori: [{ ID_Kategori: 'KAT-1', Nama_Kategori: 'Operasional' }],
    transaksi: [
      // 2025-12-31 17:00:00Z == 2026-01-01 00:00:00 WIB -> belongs in Jan 2026, NOT 2025 opening
      {
        ID_Transaksi: 'TRX-WIB-JAN',
        Timestamp: '2025-12-31T17:00:00.000Z',
        Tipe_Arus: 'Masuk',
        Nominal: 100000,
        ID_Kategori: 'KAT-1',
        ID_Anggota: '-'
      },
      // 2026-12-31 16:59:59.999Z == 2026-12-31 23:59:59 WIB -> belongs in Dec 2026
      {
        ID_Transaksi: 'TRX-WIB-DEC',
        Timestamp: '2026-12-31T16:59:59.999Z',
        Tipe_Arus: 'Keluar',
        Nominal: 25000,
        ID_Kategori: 'KAT-1',
        ID_Anggota: '-'
      },
      // Out-of-range years must be ignored (matching parse_jakarta_timestamp)
      {
        ID_Transaksi: 'TRX-OLD',
        Timestamp: '1999-12-31T23:59:59.000Z',
        Tipe_Arus: 'Masuk',
        Nominal: 999999,
        ID_Kategori: 'KAT-1',
        ID_Anggota: '-'
      },
      {
        ID_Transaksi: 'TRX-FUTURE',
        Timestamp: '2101-01-01T00:00:00.000Z',
        Tipe_Arus: 'Masuk',
        Nominal: 999999,
        ID_Kategori: 'KAT-1',
        ID_Anggota: '-'
      }
    ],
    skippedMonths: [],
    kasStart: '01-2026',
    monthlyFee: 10000,
    paymentAccount: null
  };

  const vm = computeStatsViewModel(state, { activeYear: 2026, selectedMonth: 0 });
  assert.match(vm.months[0].inText, /100\.000/);
  assert.match(vm.months[0].runText, /100\.000/);
  assert.match(vm.months[11].outText, /25\.000/);
  assert.match(vm.months[11].runText, /75\.000/);
});

test('F-11: stats-model formats billion axis ticks as M (e.g. 1M, 1,5M)', () => {
  const state = {
    anggota: [],
    kategori: [{ ID_Kategori: 'KAT-1', Nama_Kategori: 'Dana Besar' }],
    transaksi: [
      {
        ID_Transaksi: 'TRX-BIL',
        Timestamp: '2026-03-10T10:00:00.000Z',
        Tipe_Arus: 'Masuk',
        Nominal: 1_500_000_000,
        ID_Kategori: 'KAT-1',
        ID_Anggota: '-'
      }
    ],
    skippedMonths: [],
    kasStart: '01-2026',
    monthlyFee: 10000,
    paymentAccount: null
  };

  const vm = computeStatsViewModel(state, { activeYear: 2026, selectedMonth: 2 });
  // Top tick for 1.5B ceiling (niceAxisCeiling(1.5B, 3) = 1.5B -> "1,5M", 1B -> "1M", 500jt -> "500jt")
  const labels = vm.gridLines.map((g) => g.tickLabel);
  assert.ok(labels.some((l) => /M$/.test(l)), `expected billion tick ending in M, got ${JSON.stringify(labels)}`);
  assert.equal(labels[0], '1,5M');
  assert.equal(labels[1], '1M');
});

test('F-11: stats-model category breakdown tie-breaks deterministically by ID', () => {
  const state = {
    anggota: [],
    kategori: [
      { ID_Kategori: 'KAT-B', Nama_Kategori: 'Kategori Beta' },
      { ID_Kategori: 'KAT-A', Nama_Kategori: 'Kategori Alpha' }
    ],
    transaksi: [
      {
        ID_Transaksi: 'TRX-1',
        Timestamp: '2026-05-01T10:00:00.000Z',
        Tipe_Arus: 'Keluar',
        Nominal: 50000,
        ID_Kategori: 'KAT-B',
        ID_Anggota: '-'
      },
      {
        ID_Transaksi: 'TRX-2',
        Timestamp: '2026-05-02T10:00:00.000Z',
        Tipe_Arus: 'Keluar',
        Nominal: 50000,
        ID_Kategori: 'KAT-A',
        ID_Anggota: '-'
      }
    ],
    skippedMonths: [],
    kasStart: '01-2026',
    monthlyFee: 10000,
    paymentAccount: null
  };

  const vm = computeStatsViewModel(state, { activeYear: 2026, selectedMonth: 4 });
  const catLabels = vm.breakdownRows.slice(1).map((r) => r.label);
  assert.deepEqual(catLabels, ['Kategori Alpha', 'Kategori Beta']);
});

test('L-05: escapeCsvFormula neutralizes leading UTF-8 BOM before formula triggers and cash-report tie-breaks by code unit', () => {
  assert.equal(escapeCsvFormula('\uFEFF=SUM(1,2)'), '"\'\uFEFF=SUM(1,2)"');
  assert.equal(escapeCsvFormula('\uFEFF+1+1'), '"\'\uFEFF+1+1"');
  assert.equal(escapeCsvFormula('ok\n\uFEFF@cmd'), '"ok\n\'\uFEFF@cmd"');

  const report = buildMonthlyCashReport({
    transaksi: [
      { ID_Transaksi: 'a', Timestamp: '2026-05-10T10:00:00.000Z', Tipe_Arus: 'Masuk', Nominal: 1000, ID_Kategori: '', ID_Anggota: '' },
      { ID_Transaksi: 'B', Timestamp: '2026-05-10T10:00:00.000Z', Tipe_Arus: 'Masuk', Nominal: 1000, ID_Kategori: '', ID_Anggota: '' }
    ]
  }, '2026-05');
  // In ASCII / UTF-16 code-unit order, 'B' (0x42) < 'a' (0x61), unlike localeCompare('en'/'id')
  assert.deepEqual(report.details.map((d) => d.id), ['B', 'a']);
});

test('Luna: stats-model excludes zero, negative, and non-finite amounts from opening balance, monthly totals, and category breakdown', () => {
  const state = {
    anggota: [],
    kategori: [
      { ID_Kategori: 'KAT-1', Nama_Kategori: 'Operasional' },
      { ID_Kategori: 'KAT-NEG', Nama_Kategori: 'Negatif' }
    ],
    transaksi: [
      // Prior year valid + invalid
      { ID_Transaksi: 'TRX-PREV-OK', Timestamp: '2025-06-01T10:00:00.000Z', Tipe_Arus: 'Masuk', Nominal: 100000, ID_Kategori: 'KAT-1', ID_Anggota: '-' },
      { ID_Transaksi: 'TRX-PREV-NEG', Timestamp: '2025-06-02T10:00:00.000Z', Tipe_Arus: 'Masuk', Nominal: -50000, ID_Kategori: 'KAT-1', ID_Anggota: '-' },
      { ID_Transaksi: 'TRX-PREV-ZERO', Timestamp: '2025-06-03T10:00:00.000Z', Tipe_Arus: 'Keluar', Nominal: 0, ID_Kategori: 'KAT-1', ID_Anggota: '-' },
      // Active year valid + invalid
      { ID_Transaksi: 'TRX-CUR-OK', Timestamp: '2026-01-10T10:00:00.000Z', Tipe_Arus: 'Keluar', Nominal: 25000, ID_Kategori: 'KAT-1', ID_Anggota: '-' },
      { ID_Transaksi: 'TRX-CUR-ZERO', Timestamp: '2026-01-11T10:00:00.000Z', Tipe_Arus: 'Masuk', Nominal: 0, ID_Kategori: 'KAT-1', ID_Anggota: '-' },
      { ID_Transaksi: 'TRX-CUR-NEG-IN', Timestamp: '2026-01-12T10:00:00.000Z', Tipe_Arus: 'Masuk', Nominal: -20000, ID_Kategori: 'KAT-1', ID_Anggota: '-' },
      { ID_Transaksi: 'TRX-CUR-NEG-OUT', Timestamp: '2026-01-13T10:00:00.000Z', Tipe_Arus: 'Keluar', Nominal: -15000, ID_Kategori: 'KAT-NEG', ID_Anggota: '-' },
      { ID_Transaksi: 'TRX-CUR-NAN', Timestamp: '2026-01-14T10:00:00.000Z', Tipe_Arus: 'Keluar', Nominal: Number.NaN, ID_Kategori: 'KAT-NEG', ID_Anggota: '-' }
    ],
    skippedMonths: [],
    kasStart: '01-2026',
    monthlyFee: 10000,
    paymentAccount: null
  };

  const vm = computeStatsViewModel(state, { activeYear: 2026, selectedMonth: 0 });
  assert.match(vm.months[0].inText, /\b0$/);
  assert.match(vm.months[0].outText, /25\.000/);
  assert.match(vm.months[0].runText, /75\.000/);
  const catLabels = vm.breakdownRows.slice(1).map((r) => r.label);
  assert.deepEqual(catLabels, ['Operasional']);
});
