import { useState, type KeyboardEvent } from 'react';
import { Check, Pencil, Play, X } from 'lucide-react';
import { useToastSetter } from '../lib/toast';

export interface ProductionCronTask {
  key: string;
  name: string;
  cron_expression: string;
  retention_policy: string;
  enabled: boolean;
}

interface CronTasksPanelProps {
  cronTasks: ProductionCronTask[];
  backupRetentionCount: number;
  auditRetentionDays: number;
  onRefresh: () => Promise<void>;
}

export function CronTasksPanel({
  cronTasks,
  backupRetentionCount,
  auditRetentionDays,
  onRefresh,
}: CronTasksPanelProps) {
  const [runningKey, setRunningKey] = useState<string | null>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editCron, setEditCron] = useState('');
  const [editBackupCount, setEditBackupCount] = useState(backupRetentionCount);
  const [editAuditDays, setEditAuditDays] = useState(auditRetentionDays);
  const [editError, setEditError] = useState('');
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const setSuccessToast = useToastSetter('success');
  const setErrorToast = useToastSetter('error');

  async function handleRunTask(taskKey: string) {
    setRunningKey(taskKey);
    try {
      const res = await fetch('/api/audit-cron/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ key: taskKey }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorToast(data.error || '立即执行计划任务失败');
        return;
      }
      setSuccessToast(data.message || '计划任务已执行完成。');
      await onRefresh();
    } finally {
      setRunningKey(null);
    }
  }

  async function handleToggleTask(task: ProductionCronTask) {
    const res = await fetch('/api/audit-cron/tasks', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        key: task.key,
        enabled: !task.enabled,
      }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setErrorToast(data.error || '切换任务状态失败');
      return;
    }
    await onRefresh();
  }

  function startEdit(task: ProductionCronTask) {
    setEditingKey(task.key);
    setEditCron(task.cron_expression);
    setEditBackupCount(backupRetentionCount);
    setEditAuditDays(auditRetentionDays);
    setEditError('');
  }

  function cancelEdit() {
    setEditingKey(null);
    setEditError('');
  }

  async function saveEdit(task: ProductionCronTask) {
    const cronTrimmed = editCron.trim();
    const fields = cronTrimmed.split(/\s+/);
    if (fields.length !== 5 || fields.some((f) => !/^[0-9*/,\-]+$/.test(f))) {
      setEditError('Cron 规则需为 5 段格式，例如 0 3 * * *');
      return;
    }

    const payload: Record<string, unknown> = {
      key: task.key,
      cronExpression: cronTrimmed,
    };
    if (task.key === 'db_backup') {
      payload.backupRetentionCount = Math.min(90, Math.max(1, Number(editBackupCount) || 7));
    } else if (task.key === 'audit_rotate') {
      payload.auditRetentionDays = Math.min(365, Math.max(1, Number(editAuditDays) || 30));
    }

    setSavingKey(task.key);
    setEditError('');
    try {
      const res = await fetch('/api/audit-cron/tasks', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setEditError(data.error || '保存失败，请检查输入格式');
        return;
      }
      setEditingKey(null);
      setSuccessToast('计划任务规则已更新并重载调度器。');
      await onRefresh();
    } finally {
      setSavingKey(null);
    }
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>, task: ProductionCronTask) {
    if (e.key === 'Enter') {
      e.preventDefault();
      void saveEdit(task);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancelEdit();
    }
  }

  return (
    <section className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-[10px] overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            计划任务调度
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            仅开放编辑 Cron 调度规则、数据库备份保留份数与审计日志保留天数，其余字段保持只读。
          </p>
        </div>
        <span className="text-xs font-mono text-slate-500 dark:text-slate-400">robfig/cron v3</span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40">
              <th className="py-3 px-5">任务名称与保留策略</th>
              <th className="py-3 px-4">规则 (Cron)</th>
              <th className="py-3 px-4">状态</th>
              <th className="py-3 px-5 text-right">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
            {cronTasks.map((task) => {
              const isEditing = editingKey === task.key;
              return (
                <tr key={task.key} className={isEditing ? 'bg-blue-50/40 dark:bg-blue-950/20' : undefined}>
                  <td className="py-3 px-5 align-top">
                    <div className="font-medium text-slate-900 dark:text-slate-100">{task.name}</div>
                    {isEditing && task.key === 'db_backup' ? (
                      <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px]">
                        <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                          <span>保留份数</span>
                          <input
                            type="number"
                            min={1}
                            max={90}
                            aria-label="数据库备份保留份数"
                            value={editBackupCount}
                            onChange={(e) => setEditBackupCount(Number(e.target.value))}
                            onKeyDown={(e) => handleKeyDown(e, task)}
                            className="w-16 px-2 py-1 font-mono tabular-nums rounded-md border border-blue-400 dark:border-blue-600 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                          />
                          <span>份</span>
                        </label>
                      </div>
                    ) : isEditing && task.key === 'audit_rotate' ? (
                      <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px]">
                        <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                          <span>保留天数</span>
                          <input
                            type="number"
                            min={1}
                            max={365}
                            aria-label="审计日志保留天数"
                            value={editAuditDays}
                            onChange={(e) => setEditAuditDays(Number(e.target.value))}
                            onKeyDown={(e) => handleKeyDown(e, task)}
                            className="w-16 px-2 py-1 font-mono tabular-nums rounded-md border border-blue-400 dark:border-blue-600 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                          />
                          <span>天</span>
                        </label>
                      </div>
                    ) : (
                      <div className="text-slate-500 dark:text-slate-400 mt-0.5">{task.retention_policy}</div>
                    )}
                  </td>

                  <td className="py-3 px-4 font-mono text-slate-700 dark:text-slate-300 whitespace-nowrap align-top">
                    {isEditing ? (
                      <div className="space-y-1">
                        <input
                          type="text"
                          aria-label="编辑 Cron 规则"
                          value={editCron}
                          onChange={(e) => {
                            setEditCron(e.target.value);
                            setEditError('');
                          }}
                          onKeyDown={(e) => handleKeyDown(e, task)}
                          placeholder="0 3 * * *"
                          className="w-36 px-2.5 py-1.5 text-xs font-mono rounded-md border border-blue-400 dark:border-blue-600 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                        />
                        {editError && (
                          <div className="text-[11px] font-sans text-red-600 dark:text-red-400 whitespace-normal max-w-[190px]">
                            {editError}
                          </div>
                        )}
                      </div>
                    ) : (
                      task.cron_expression
                    )}
                  </td>

                  <td className="py-3 px-4 align-top">
                    <button
                      type="button"
                      onClick={() => handleToggleTask(task)}
                      className={`font-medium whitespace-nowrap ${
                        task.enabled ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'
                      }`}
                    >
                      {task.enabled ? '已启用' : '已暂停'}
                    </button>
                  </td>

                  <td className="py-3 px-5 text-right align-top">
                    <div className="inline-flex items-center justify-end gap-1.5">
                      {isEditing ? (
                        <>
                          <button
                            type="button"
                            disabled={savingKey === task.key}
                            onClick={() => saveEdit(task)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium whitespace-nowrap shrink-0"
                          >
                            <Check className="w-3 h-3" />
                            {savingKey === task.key ? '保存中...' : '保存'}
                          </button>
                          <button
                            type="button"
                            onClick={cancelEdit}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                          >
                            <X className="w-3 h-3" />
                            取消
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => startEdit(task)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                          >
                            <Pencil className="w-3 h-3" />
                            编辑
                          </button>
                          <button
                            type="button"
                            disabled={runningKey === task.key}
                            onClick={() => handleRunTask(task.key)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                          >
                            <Play className="w-3 h-3" />
                            {runningKey === task.key ? '运行中...' : '立即执行'}
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
            {cronTasks.length === 0 && (
              <tr>
                <td colSpan={4} className="py-10 text-center text-slate-400">
                  暂无计划任务配置。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
