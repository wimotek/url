import { useState, type FormEvent } from 'react';
import {
  Ban,
  CheckCircle2,
  CornerUpRight,
  Globe,
  Plus,
  Save,
  Send,
  ShieldCheck,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { useToastSetter } from '../lib/toast';

export interface ProductionDomain {
  id: string;
  host: string;
  isDefault: boolean;
  isSystem?: boolean;
  enabled?: boolean;
  prefixes?: string[];
  rootRedirectEnabled: boolean;
  rootRedirectUrl: string;
  allowedTiers: string[];
  dnsVerified: boolean;
  linkCount: number;
  clicks: number;
  createdAt: string;
}

const TIER_OPTIONS = [
  { id: 'free', label: 'Free' },
  { id: 'pro', label: 'Pro' },
  { id: 'enterprise', label: 'Enterprise' },
  { id: 'unlimited', label: 'Unlimited' },
];

const PREFIX_REGEX = /^[a-z0-9][a-z0-9_-]{0,15}$/;

function normalizePrefixInput(raw: string): string {
  return raw.trim().replace(/^\/+|\/+$/g, '').toLowerCase();
}

export function DomainsPanel({
  domains,
  seoIndexNowKey,
  isAdmin,
  onRefresh,
}: {
  domains: ProductionDomain[];
  seoIndexNowKey: string;
  isAdmin: boolean;
  onRefresh: () => Promise<void>;
}) {
  const [newHost, setNewHost] = useState('');
  const [newRootEnabled, setNewRootEnabled] = useState(false);
  const [newRootUrl, setNewRootUrl] = useState('https://wimotek.com');
  const [newTiers, setNewTiers] = useState<string[]>([]);
  const [newPrefixes, setNewPrefixes] = useState<string[]>(['get']);
  const [newPrefixInput, setNewPrefixInput] = useState('');
  const [rootDrafts, setRootDrafts] = useState<Record<string, string>>({});
  const [prefixDrafts, setPrefixDrafts] = useState<Record<string, string[]>>({});
  const [rowPrefixInputs, setRowPrefixInputs] = useState<Record<string, string>>({});
  const setMsg = useToastSetter('auto');
  const setSeoMsg = useToastSetter('auto');
  const [deleteTarget, setDeleteTarget] = useState<ProductionDomain | null>(null);
  const [migrateTo, setMigrateTo] = useState('');

  function addPrefixToNew() {
    const clean = normalizePrefixInput(newPrefixInput);
    if (!clean) return;
    if (!PREFIX_REGEX.test(clean)) {
      setMsg('路由前缀仅支持小写字母、数字、连字符(-)或下划线(_)，长度 1-16 位');
      return;
    }
    if (!newPrefixes.includes(clean)) {
      setNewPrefixes((prev) => [...prev, clean]);
    }
    setNewPrefixInput('');
  }

  function addPrefixToRow(d: ProductionDomain) {
    const clean = normalizePrefixInput(rowPrefixInputs[d.id] || '');
    if (!clean) return;
    if (!PREFIX_REGEX.test(clean)) {
      setMsg('路由前缀仅支持小写字母、数字、连字符(-)或下划线(_)，长度 1-16 位');
      return;
    }
    const current = prefixDrafts[d.id] ?? d.prefixes ?? ['get'];
    if (!current.includes(clean)) {
      setPrefixDrafts((prev) => ({ ...prev, [d.id]: [...current, clean] }));
    }
    setRowPrefixInputs((prev) => ({ ...prev, [d.id]: '' }));
  }

  async function handleAddDomain(e: FormEvent) {
    e.preventDefault();
    setMsg('');
    const pendingPrefixes = [...newPrefixes];
    const extra = normalizePrefixInput(newPrefixInput);
    if (extra) {
      if (!PREFIX_REGEX.test(extra)) {
        setMsg('路由前缀仅支持小写字母、数字、连字符(-)或下划线(_)，长度 1-16 位');
        return;
      }
      if (!pendingPrefixes.includes(extra)) {
        pendingPrefixes.push(extra);
      }
    }
    const res = await fetch('/api/domains', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        host: newHost.trim(),
        rootRedirectEnabled: newRootEnabled,
        rootRedirectUrl: newRootUrl.trim(),
        allowedTiers: newTiers,
        prefixes: pendingPrefixes,
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMsg(body.error || '添加域名失败');
      return;
    }
    setNewHost('');
    setNewTiers([]);
    setNewPrefixes(['get']);
    setNewPrefixInput('');
    setMsg(`已添加域名 ${body.host}`);
    await onRefresh();
  }

  async function patchDomain(d: ProductionDomain, payload: Record<string, unknown>, successMsg: string) {
    const res = await fetch(`/api/domains/${d.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(payload),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMsg(body.error || '保存域名配置失败');
      return;
    }
    setPrefixDrafts((prev) => {
      const next = { ...prev };
      delete next[d.id];
      return next;
    });
    setMsg(successMsg);
    await onRefresh();
  }

  async function handleDeleteDomain(d: ProductionDomain, force = false, migrateHost = '') {
    if (d.isSystem) return;
    const qs = migrateHost
      ? `?migrateTo=${encodeURIComponent(migrateHost)}`
      : force
      ? '?force=1'
      : '';
    const res = await fetch(`/api/domains/${d.id}${qs}`, {
      method: 'DELETE',
      credentials: 'include',
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMsg(body.error || '删除失败');
      return;
    }
    setDeleteTarget(null);
    setMsg(`已删除域名 ${d.host}`);
    await onRefresh();
  }

  async function handleSeoPing() {
    setSeoMsg('正在推送公开短链至搜索引擎...');
    const res = await fetch('/api/seo/ping', { method: 'POST', credentials: 'include' });
    const body = await res.json().catch(() => ({}));
    if (res.ok) {
      setSeoMsg(`已提交 ${body.submittedUrls ?? 0} 条允许收录短链至 IndexNow / Google Sitemap / Baidu。`);
    } else {
      setSeoMsg(body.error || '推送失败');
    }
  }

  const migrationTargets = deleteTarget
    ? domains.filter((x) => x.id !== deleteTarget.id && x.enabled !== false)
    : [];

  return (
    <div className="space-y-6 text-xs">
      {isAdmin && (
        <form onSubmit={handleAddDomain} className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-[10px] p-5 space-y-4">
          <div className="space-y-0.5">
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <Globe className="w-4 h-4 text-blue-600" />
              多域名与路由解析管理
            </h2>
            <p className="text-slate-500">
              默认以根路径 <span className="font-mono">/{'{slug}'}</span> 为主，可为每个域名按需启用扩展前缀（如 <span className="font-mono">/get/</span>）。网站域名禁删除，支持禁用短链解析。
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
            <input
              required
              value={newHost}
              onChange={(e) => setNewHost(e.target.value)}
              placeholder="新增域名，如 go.example.com"
              className="md:col-span-4 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent font-mono"
            />
            <input
              value={newRootUrl}
              onChange={(e) => setNewRootUrl(e.target.value)}
              placeholder="根路径 / 301 目标地址 https://..."
              className="md:col-span-5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent font-mono"
            />
            <div className="md:col-span-3 flex items-center gap-2">
              <button
                type="button"
                onClick={() => setNewRootEnabled((v) => !v)}
                title={newRootEnabled ? '根路径 301 转发：已开启' : '根路径 301 转发：已关闭'}
                aria-label="切换新域名根路径 301 转发"
                className={`p-2 rounded-lg border transition-colors shrink-0 ${
                  newRootEnabled
                    ? 'border-blue-600 text-blue-600 dark:text-blue-400 bg-blue-50/70 dark:bg-blue-950/40'
                    : 'border-slate-300 dark:border-slate-700 text-slate-500'
                }`}
              >
                <CornerUpRight className="w-4 h-4" />
              </button>
              <button type="submit" className="flex-1 inline-flex items-center justify-center gap-1 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium whitespace-nowrap">
                <Plus className="w-3.5 h-3.5" />
                添加域名
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-slate-600 dark:text-slate-400 font-medium">解析路径：</span>
              <span className="px-2 py-0.5 rounded bg-slate-200/70 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-mono">
                / (默认主路由)
              </span>
              {newPrefixes.map((p) => (
                <span
                  key={p}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 font-mono"
                >
                  /{p}/
                  <button
                    type="button"
                    onClick={() => setNewPrefixes((prev) => prev.filter((item) => item !== p))}
                    aria-label={`移除前缀 ${p}`}
                    className="text-blue-500 hover:text-red-600"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
              <div className="inline-flex items-center gap-1">
                <input
                  value={newPrefixInput}
                  onChange={(e) => setNewPrefixInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addPrefixToNew();
                    }
                  }}
                  placeholder="扩展前缀如 get"
                  className="w-28 px-2 py-1 text-[11px] font-mono rounded border border-slate-300 dark:border-slate-700 bg-transparent"
                />
                <button
                  type="button"
                  onClick={addPrefixToNew}
                  title="添加路由前缀"
                  aria-label="添加路由前缀"
                  className="p-1 rounded border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-blue-500 hover:text-blue-600"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <span className="text-slate-500">开放级别：</span>
              {TIER_OPTIONS.map((tier) => (
                <label key={tier.id} className="inline-flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={newTiers.includes(tier.id)}
                    onChange={(e) =>
                      setNewTiers((prev) =>
                        e.target.checked ? [...prev, tier.id] : prev.filter((x) => x !== tier.id)
                      )
                    }
                  />
                  <span>{tier.label}</span>
                </label>
              ))}
            </div>
          </div>
        </form>
      )}

      <section className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-[10px] divide-y divide-slate-200 dark:divide-slate-800">
        {domains.map((d) => {
          const isEnabled = d.enabled !== false;
          const draftUrl = rootDrafts[d.id] ?? d.rootRedirectUrl;
          const draftPrefixes = prefixDrafts[d.id] ?? d.prefixes ?? ['get'];
          const deleteDisabled = Boolean(d.isSystem) || d.isDefault;
          const deleteTitle = d.isSystem
            ? '网站域名禁止删除，如需停用请点击禁用'
            : d.isDefault
            ? '默认域名不能直接删除，请先切换其他默认域名'
            : '删除域名';

          return (
            <div key={d.id} className={`p-4 space-y-2.5 ${isEnabled ? '' : 'opacity-70'}`}>
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                    <Globe className={`w-4 h-4 shrink-0 ${isEnabled ? 'text-blue-600' : 'text-slate-400'}`} />
                    <span className={`font-mono ${isEnabled ? '' : 'line-through text-slate-500'}`}>{d.host}</span>
                    {d.isSystem && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 dark:text-indigo-400">
                        <ShieldCheck className="w-3.5 h-3.5" />
                        网站域名
                      </span>
                    )}
                    {d.isDefault && (
                      <span className="text-[11px] font-medium text-blue-600 dark:text-blue-400">· 默认</span>
                    )}
                    {!isEnabled && (
                      <span className="text-[11px] font-medium text-amber-600 dark:text-amber-400">· 已禁用</span>
                    )}
                    {d.rootRedirectEnabled && (
                      <span className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400">· 根路径 301</span>
                    )}
                  </div>
                  <div className="text-slate-500 flex flex-wrap items-center gap-1.5 pl-6 font-mono">
                    <span>{d.linkCount} 条短链</span>
                    <span aria-hidden="true">·</span>
                    <span>{d.clicks} 点击</span>
                    <span aria-hidden="true">·</span>
                    <span>{d.allowedTiers.length > 0 ? d.allowedTiers.join(', ') : '全部级别'}</span>
                  </div>
                </div>

                {isAdmin && (
                  <div className="flex flex-wrap items-center gap-1.5 pl-6 lg:pl-0">
                    <input
                      value={draftUrl}
                      onChange={(e) => setRootDrafts((prev) => ({ ...prev, [d.id]: e.target.value }))}
                      aria-label={`${d.host} 根路径 301 目标地址`}
                      placeholder="https://..."
                      className="w-52 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent font-mono"
                    />
                    {!d.isDefault && (
                      <button
                        type="button"
                        onClick={() => patchDomain(d, { isDefault: true }, `已将 ${d.host} 设为默认域名`)}
                        title="设为默认域名"
                        aria-label={`将 ${d.host} 设为默认域名`}
                        className="p-2 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-blue-500 hover:text-blue-600 shrink-0"
                      >
                        <Star className="w-4 h-4" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        patchDomain(
                          d,
                          {
                            rootRedirectEnabled: !d.rootRedirectEnabled,
                            rootRedirectUrl: draftUrl,
                            prefixes: draftPrefixes,
                          },
                          `${d.host} 根路径 301 转发已${!d.rootRedirectEnabled ? '开启' : '关闭'}`
                        )
                      }
                      title={d.rootRedirectEnabled ? '根路径 / 301 转发：已开启（点击关闭）' : '根路径 / 301 转发：已关闭（点击开启）'}
                      aria-label={d.rootRedirectEnabled ? `关闭 ${d.host} 根路径 301 转发` : `开启 ${d.host} 根路径 301 转发`}
                      className={`p-2 rounded-lg border transition-colors shrink-0 ${
                        d.rootRedirectEnabled
                          ? 'border-blue-600 text-blue-600 dark:text-blue-400 bg-blue-50/60 dark:bg-blue-950/30'
                          : 'border-slate-300 dark:border-slate-700 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      <CornerUpRight className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        patchDomain(
                          d,
                          { enabled: !isEnabled },
                          `${d.host} 已${!isEnabled ? '启用' : '禁用'}短链解析`
                        )
                      }
                      title={isEnabled ? '禁用该域名短链解析' : '启用该域名短链解析'}
                      aria-label={isEnabled ? `禁用域名 ${d.host}` : `启用域名 ${d.host}`}
                      className={`p-2 rounded-lg border transition-colors shrink-0 ${
                        isEnabled
                          ? 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-amber-500 hover:text-amber-600'
                          : 'border-emerald-500 text-emerald-600 dark:text-emerald-400 bg-emerald-50/60 dark:bg-emerald-950/30'
                      }`}
                    >
                      {isEnabled ? <Ban className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        patchDomain(
                          d,
                          { rootRedirectUrl: draftUrl, prefixes: draftPrefixes },
                          `已保存 ${d.host} 配置`
                        )
                      }
                      title="保存配置"
                      aria-label={`保存 ${d.host} 配置`}
                      className="p-2 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 shrink-0"
                    >
                      <Save className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      disabled={deleteDisabled}
                      onClick={() => {
                        setDeleteTarget(d);
                        const fallback = domains.find((x) => x.id !== d.id && x.enabled !== false)?.host || '';
                        setMigrateTo(fallback);
                      }}
                      title={deleteTitle}
                      aria-label={`删除域名 ${d.host}`}
                      className="p-2 rounded-lg border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-35 disabled:cursor-not-allowed shrink-0"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>

              {/* Integrated Route Prefixes Row */}
              <div className="flex flex-wrap items-center gap-2 pl-6">
                <span className="text-slate-600 dark:text-slate-400 font-medium">解析路径：</span>
                <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-mono text-[11px]">
                  / (默认)
                </span>
                {draftPrefixes.map((p) => (
                  <span
                    key={p}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 font-mono text-[11px]"
                  >
                    /{p}/
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() =>
                          setPrefixDrafts((prev) => ({
                            ...prev,
                            [d.id]: draftPrefixes.filter((item) => item !== p),
                          }))
                        }
                        aria-label={`移除 ${d.host} 前缀 ${p}`}
                        title={`移除前缀 /${p}/（点击保存生效）`}
                        className="text-blue-500 hover:text-red-600"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </span>
                ))}
                {isAdmin && (
                  <div className="inline-flex items-center gap-1">
                    <input
                      value={rowPrefixInputs[d.id] || ''}
                      onChange={(e) => setRowPrefixInputs((prev) => ({ ...prev, [d.id]: e.target.value }))}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          addPrefixToRow(d);
                        }
                      }}
                      placeholder="新增前缀"
                      aria-label={`为 ${d.host} 添加路由前缀`}
                      className="w-24 px-2 py-0.5 text-[11px] font-mono rounded border border-slate-300 dark:border-slate-700 bg-transparent"
                    />
                    <button
                      type="button"
                      onClick={() => addPrefixToRow(d)}
                      title="添加前缀（点击右侧保存按钮生效）"
                      aria-label={`确认添加 ${d.host} 路由前缀`}
                      className="p-0.5 rounded border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-blue-500 hover:text-blue-600"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </section>

      {/* SEO Sitemap & IndexNow Push */}
      <section className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-[10px] p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="text-sm font-semibold">SEO 站点地图与搜索引擎推送</div>
          <div className="text-slate-500 font-mono">
            Sitemap: <a href="/sitemap.xml" target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">/sitemap.xml</a> · IndexNow Key: {seoIndexNowKey || '(auto)'}
          </div>
        </div>
        <button type="button" onClick={handleSeoPing} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-medium">
          <Send className="w-3.5 h-3.5" />
          立即推送搜索引擎收录
        </button>
      </section>

      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-[10px] p-5 space-y-4">
            <h3 className="text-sm font-semibold">确认删除域名 {deleteTarget.host}</h3>
            {deleteTarget.linkCount > 0 ? (
              <>
                <p className="text-slate-500">该域名下仍有 {deleteTarget.linkCount} 条短链接。请选择迁移目标域名或连同短链一起删除：</p>
                <select
                  value={migrateTo}
                  onChange={(e) => setMigrateTo(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent font-mono"
                >
                  {migrationTargets.map((x) => (
                    <option key={x.id} value={x.host}>
                      迁移至 {x.host}
                    </option>
                  ))}
                </select>
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setDeleteTarget(null)} className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700">
                    取消
                  </button>
                  <button type="button" onClick={() => handleDeleteDomain(deleteTarget, true)} className="px-3 py-1.5 rounded-lg bg-red-600 text-white">
                    强制一并删除
                  </button>
                  {migrateTo && (
                    <button type="button" onClick={() => handleDeleteDomain(deleteTarget, false, migrateTo)} className="px-3 py-1.5 rounded-lg bg-blue-600 text-white">
                      迁移短链并删除
                    </button>
                  )}
                </div>
              </>
            ) : (
              <>
                <p className="text-slate-500 leading-relaxed">
                  确定要永久删除域名 <strong className="font-mono text-slate-900 dark:text-slate-100">{deleteTarget.host}</strong> 吗？删除后无法恢复。
                </p>
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setDeleteTarget(null)} className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700">
                    取消
                  </button>
                  <button type="button" onClick={() => handleDeleteDomain(deleteTarget, false)} className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white font-medium">
                    确认删除
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
