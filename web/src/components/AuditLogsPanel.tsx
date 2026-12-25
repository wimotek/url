import { useMemo, useState } from 'react';
import { RotateCcw, Search, X } from 'lucide-react';
import { useToastSetter } from '../lib/toast';

export interface ProductionAuditLog {
  id: string;
  actor: string;
  action: string;
  resource: string;
  ip: string;
  region: string;
  status: string;
  detail: string;
  timestamp: string;
}

interface AuditLogsPanelProps {
  auditLogs: ProductionAuditLog[];
  retentionDays: number;
  maxRows?: number;
  onRefresh: () => Promise<void>;
}

export function AuditLogsPanel({
  auditLogs,
  retentionDays,
  maxRows = 50000,
  onRefresh,
}: AuditLogsPanelProps) {
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'success' | 'blocked' | 'failed'>('all');
  const [rotating, setRotating] = useState(false);
  const setSuccessToast = useToastSetter('success');
  const setErrorToast = useToastSetter('error');

  const filteredLogs = useMemo(() => {
    const q = query.trim().toLowerCase();
    return auditLogs.filter((log) => {
      if (statusFilter !== 'all' && log.status !== statusFilter) return false;
      if (!q) return true;
      return (
        log.actor.toLowerCase().includes(q) ||
        log.action.toLowerCase().includes(q) ||
        log.resource.toLowerCase().includes(q) ||
        log.ip.toLowerCase().includes(q) ||
        log.region.toLowerCase().includes(q) ||
        log.detail.toLowerCase().includes(q)
      );
    });
  }, [auditLogs, query, statusFilter]);

  async function handleRotateAudit() {
    setRotating(true);
    try {
      const res = await fetch('/api/audit/rotate', {
        method: 'POST',
        credentials: 'include',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorToast(data.error || '执行审计日志归档失败');
        return;
      }
      setSuccessToast('已完成滚动归档与过期审计日志清理。');
      await onRefresh();
    } finally {
      setRotating(false);
    }
  }

  return (
    <div className="space-y-6">
      <section className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-[10px] overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              审计日志与滚动归档
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
              保留周期：{retentionDays} 天 · 上限 {maxRows.toLocaleString()} 行 · 每日 JSONL 归档于 /data/logs
            </p>
          </div>
          <button
            type="button"
            disabled={rotating}
            onClick={handleRotateAudit}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            {rotating ? '归档中...' : '立即执行滚动归档'}
          </button>
        </div>

        {/* Search & Status Filter Toolbar */}
        <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/30 flex flex-wrap items-center gap-2.5 text-xs">
          <div className="relative flex-1 min-w-[220px] max-w-md">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              aria-label="搜索审计日志"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && query) {
                  e.preventDefault();
                  setQuery('');
                }
              }}
              placeholder="搜索操作人、动作、资源路径、IP、地区或详情..."
              className="w-full pl-8 pr-8 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="清空搜索"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <select
            aria-label="按状态筛选审计日志"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | 'success' | 'blocked' | 'failed')}
            className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200"
          >
            <option value="all">全部状态</option>
            <option value="success">成功 (success)</option>
            <option value="blocked">已拦截 (blocked)</option>
            <option value="failed">失败 (failed)</option>
          </select>

          <span className="text-slate-500 dark:text-slate-400 font-mono tabular-nums ml-auto">
            {filteredLogs.length} / {auditLogs.length} 条
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40">
                <th className="py-2.5 px-5">时间</th>
                <th className="py-2.5 px-4">操作人与来源</th>
                <th className="py-2.5 px-4">动作与资源</th>
                <th className="py-2.5 px-4">状态</th>
                <th className="py-2.5 px-5">详情</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {filteredLogs.map((log) => (
                <tr key={log.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-900/30">
                  <td className="py-2.5 px-5 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                    {log.timestamp.replace('T', ' ').slice(0, 19)}
                  </td>
                  <td className="py-2.5 px-4">
                    <div className="font-medium text-slate-900 dark:text-slate-100">{log.actor}</div>
                    <div className="font-mono text-slate-500 dark:text-slate-400">
                      {log.ip} · {log.region}
                    </div>
                  </td>
                  <td className="py-2.5 px-4 font-mono text-slate-800 dark:text-slate-200">
                    <div>{log.action}</div>
                    <div className="text-slate-500 dark:text-slate-400 truncate max-w-[240px]">
                      {log.resource}
                    </div>
                  </td>
                  <td className="py-2.5 px-4 font-medium whitespace-nowrap">
                    <span
                      className={
                        log.status === 'success'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : log.status === 'blocked'
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-red-600 dark:text-red-400'
                      }
                    >
                      {log.status}
                    </span>
                  </td>
                  <td className="py-2.5 px-5 text-slate-600 dark:text-slate-300 max-w-md break-words">
                    {log.detail}
                  </td>
                </tr>
              ))}
              {filteredLogs.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-slate-400 dark:text-slate-500">
                    未找到匹配的审计日志记录。
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
