import { useState } from 'react';
import { Database, HardDriveDownload, RotateCcw, Trash2, X } from 'lucide-react';
import { useToastSetter } from '../lib/toast';

export interface ProductionBackupFile {
  filename: string;
  sizeBytes: number;
  createdAt: string;
}

interface DatabaseBackupsPanelProps {
  dbDriver: string;
  backupRetentionCount: number;
  backups: ProductionBackupFile[];
  onRefresh: () => Promise<void>;
}

export function DatabaseBackupsPanel({
  dbDriver,
  backupRetentionCount,
  backups,
  onRefresh,
}: DatabaseBackupsPanelProps) {
  const [creating, setCreating] = useState(false);
  const [busyFilename, setBusyFilename] = useState<string | null>(null);
  const [confirmRestore, setConfirmRestore] = useState<ProductionBackupFile | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<ProductionBackupFile | null>(null);
  const setSuccessToast = useToastSetter('success');
  const setErrorToast = useToastSetter('error');

  async function handleCreateBackup() {
    setCreating(true);
    try {
      const res = await fetch('/api/backups/run', {
        method: 'POST',
        credentials: 'include',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorToast(data.error || '创建数据库备份失败');
        return;
      }
      setSuccessToast(`已创建新备份：${data.file || ''}`);
      await onRefresh();
    } finally {
      setCreating(false);
    }
  }

  async function handleConfirmRestore() {
    if (!confirmRestore) return;
    const target = confirmRestore;
    setConfirmRestore(null);
    setBusyFilename(target.filename);
    try {
      const res = await fetch(`/api/backups/${encodeURIComponent(target.filename)}/restore`, {
        method: 'POST',
        credentials: 'include',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorToast(data.error || '恢复备份失败');
        return;
      }
      setSuccessToast(
        data.safetyBackup
          ? `已从 ${target.filename} 恢复（已自动生成保护快照 ${data.safetyBackup}）。`
          : `已从备份 ${target.filename} 恢复。`
      );
      await onRefresh();
    } finally {
      setBusyFilename(null);
    }
  }

  async function handleConfirmDelete() {
    if (!confirmDelete) return;
    const target = confirmDelete;
    setConfirmDelete(null);
    setBusyFilename(target.filename);
    try {
      const res = await fetch(`/api/backups/${encodeURIComponent(target.filename)}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorToast(data.error || '删除备份失败');
        return;
      }
      setSuccessToast(`已删除备份：${target.filename}`);
      await onRefresh();
    } finally {
      setBusyFilename(null);
    }
  }

  function formatSize(bytes: number): string {
    if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  return (
    <div className="space-y-5">
      {/* Architecture & Concurrency Summary */}
      <section className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-[10px] p-5 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
        <div className="space-y-1">
          <div className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
            <Database className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            数据库引擎：{dbDriver === 'mysql' ? 'MySQL 连接池' : 'SQLite3 (WAL 双池)'}
          </div>
          <p className="text-slate-500 dark:text-slate-400 leading-relaxed">
            {dbDriver === 'mysql'
              ? '已启用连接池，自动支持 utf8mb4 与事务并发保护。'
              : '读写连接池分离（并发读池 + 单写锁序列化 + busy_timeout），避免 SQLITE_BUSY 与互锁。'}
          </p>
        </div>

        <div className="space-y-1">
          <div className="font-semibold text-slate-900 dark:text-slate-100">
            缓存层：自动回退保护
          </div>
          <p className="text-slate-500 dark:text-slate-400 leading-relaxed">
            Redis 异常或未配置时自动切换至内存 + <code className="font-mono">kv_cache</code> 表，兼容 SQLite3 与 MySQL 语法。
          </p>
        </div>

        <div className="space-y-1">
          <div className="font-semibold text-slate-900 dark:text-slate-100">
            保留策略
          </div>
          <p className="text-slate-500 dark:text-slate-400 leading-relaxed tabular-nums">
            自动保留最新 <strong>{backupRetentionCount}</strong> 份数据库快照（可在「计划任务」中调整）。
          </p>
        </div>
      </section>

      {/* Backups List */}
      <section className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-[10px] overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              数据库备份快照
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              支持手动创建一致性快照、安全恢复（恢复前自动生成保护快照）与删除过期备份。
            </p>
          </div>
          <button
            type="button"
            disabled={creating}
            onClick={handleCreateBackup}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            <HardDriveDownload className="w-3.5 h-3.5" />
            {creating ? '备份中...' : '立即创建备份'}
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40">
                <th className="py-2.5 px-5">备份文件</th>
                <th className="py-2.5 px-4">大小</th>
                <th className="py-2.5 px-4">创建时间</th>
                <th className="py-2.5 px-5 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {backups.map((b) => {
                const isBusy = busyFilename === b.filename;
                return (
                  <tr key={b.filename}>
                    <td className="py-3 px-5 font-mono text-slate-800 dark:text-slate-200">
                      {b.filename}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {formatSize(b.sizeBytes)}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {b.createdAt.replace('T', ' ').slice(0, 19)}
                    </td>
                    <td className="py-3 px-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setConfirmRestore(b)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-blue-300 dark:border-blue-800 text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/30 disabled:opacity-50"
                        >
                          <RotateCcw className="w-3 h-3" />
                          恢复
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setConfirmDelete(b)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-red-300 dark:border-red-900/70 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50"
                        >
                          <Trash2 className="w-3 h-3" />
                          删除
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {backups.length === 0 && (
                <tr>
                  <td colSpan={4} className="py-10 text-center text-slate-400">
                    暂无数据库备份快照，请点击右上角「立即创建备份」。
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Restore Confirmation Modal */}
      {confirmRestore && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-[10px] p-5 space-y-4 shadow-xl text-xs">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">确认恢复数据库备份</h3>
              <button
                type="button"
                onClick={() => setConfirmRestore(null)}
                aria-label="关闭弹窗"
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
              确定要从备份 <code className="font-mono text-slate-900 dark:text-slate-100">{confirmRestore.filename}</code>{' '}
              恢复数据吗？系统将在执行恢复前自动创建一份当前状态的保护快照，以防误操作。
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmRestore(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleConfirmRestore}
                className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium"
              >
                确认恢复
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {confirmDelete && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-[10px] p-5 space-y-4 shadow-xl text-xs">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">确认删除备份</h3>
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                aria-label="关闭弹窗"
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
              确定要永久删除备份文件 <code className="font-mono text-slate-900 dark:text-slate-100">{confirmDelete.filename}</code>{' '}
              吗？删除后无法找回。
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white font-medium"
              >
                永久删除
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
