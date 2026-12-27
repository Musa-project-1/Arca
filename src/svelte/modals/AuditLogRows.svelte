<script lang="ts">
  import { auditLogStore } from '../stores/master.svelte';
  import { openAuditTransaction, deleteAuditLogEntry } from '../handlers/audit-log';
</script>

{#if auditLogStore.status === 'loading'}
  <tr><td colspan="3" class="td-muted-center">Memuat...</td></tr>
{:else if auditLogStore.status === 'error'}
  <tr><td colspan="3" class="td-muted-center text-danger">{auditLogStore.errorMessage || 'Gagal memuat log.'}</td></tr>
{:else if auditLogStore.rows.length === 0}
  <tr><td colspan="3" class="td-muted-center">{auditLogStore.totalCount === 0 ? 'Belum ada aktivitas tercatat.' : 'Tidak ada aktivitas yang cocok dengan filter.'}</td></tr>
{:else}
  {#each auditLogStore.rows as row (row.key)}
    <tr>
      <td class="td-audit-time">{row.timestampText}</td>
      <td class="td-audit-aksi ws-nowrap"><span class="audit-action-pill is-{row.tone}"><i class="ph {row.icon}" aria-hidden="true"></i> {row.label}</span></td>
      <td class="td-audit-detail">{row.detail}{#if row.actor || row.canOpenTrx || row.trxDeleted || (auditLogStore.level === 'superadmin' && row.idLog)}<div class="audit-detail-meta">{#if row.actor}<span class="audit-actor-chip"><i class="ph ph-user" aria-hidden="true"></i> {row.actor}</span>{/if}{#if row.canOpenTrx && row.targetTrxId}<button type="button" class="audit-trx-link" data-trx-id={row.targetTrxId} onclick={() => openAuditTransaction(row.targetTrxId!)}><i class="ph ph-receipt" aria-hidden="true"></i> <span>Lihat Struk</span></button>{:else if row.trxDeleted}<span class="audit-trx-deleted"><i class="ph ph-prohibit" aria-hidden="true"></i> <span>Sudah dihapus</span></span>{/if}{#if auditLogStore.level === 'superadmin' && row.idLog}<button type="button" class="audit-del-btn" data-id-log={row.idLog} title="Hapus entri log" aria-label="Hapus entri log" onclick={() => deleteAuditLogEntry(row.idLog!, row.label)}><i class="ph ph-trash" aria-hidden="true"></i></button>{/if}</div>{/if}</td>
    </tr>
  {/each}
{/if}
