import { useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, RefreshCw } from 'lucide-react';

interface TurnstileRenderOptions {
  sitekey: string;
  theme?: 'light' | 'dark' | 'auto';
  language?: string;
  callback?: (token: string) => void;
  'expired-callback'?: () => void;
  'error-callback'?: (errorCode?: string) => void;
  'timeout-callback'?: () => void;
}

interface TurnstileApi {
  render: (container: HTMLElement, options: TurnstileRenderOptions) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const TURNSTILE_SCRIPT_ID = 'cf-turnstile-api-script';
const TURNSTILE_SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

let turnstileScriptPromise: Promise<TurnstileApi> | null = null;

function loadTurnstileScript(): Promise<TurnstileApi> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Window unavailable'));
  }
  if (window.turnstile) {
    return Promise.resolve(window.turnstile);
  }
  if (turnstileScriptPromise) {
    return turnstileScriptPromise;
  }

  turnstileScriptPromise = new Promise<TurnstileApi>((resolve, reject) => {
    const existing = document.getElementById(TURNSTILE_SCRIPT_ID) as HTMLScriptElement | null;
    const waitForReady = () => {
      let attempts = 0;
      const poll = () => {
        if (window.turnstile) {
          resolve(window.turnstile);
          return;
        }
        attempts += 1;
        if (attempts > 50) {
          turnstileScriptPromise = null;
          reject(new Error('Cloudflare Turnstile script initialized without API'));
          return;
        }
        window.setTimeout(poll, 100);
      };
      poll();
    };

    if (existing) {
      existing.addEventListener('load', waitForReady, { once: true });
      existing.addEventListener(
        'error',
        () => {
          turnstileScriptPromise = null;
          existing.remove();
          reject(new Error('Failed to load Cloudflare Turnstile script'));
        },
        { once: true }
      );
      waitForReady();
      return;
    }

    const script = document.createElement('script');
    script.id = TURNSTILE_SCRIPT_ID;
    script.src = TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = waitForReady;
    script.onerror = () => {
      turnstileScriptPromise = null;
      script.remove();
      reject(new Error('Failed to load Cloudflare Turnstile script'));
    };
    document.head.appendChild(script);
  });

  return turnstileScriptPromise;
}

interface TurnstileWidgetProps {
  siteKey: string;
  theme?: 'light' | 'dark' | 'auto';
  resetKey?: number;
  onTokenChange: (token: string) => void;
}

export function TurnstileWidget({
  siteKey,
  theme = 'auto',
  resetKey = 0,
  onTokenChange,
}: TurnstileWidgetProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenChangeRef = useRef(onTokenChange);
  onTokenChangeRef.current = onTokenChange;

  const [status, setStatus] = useState<'loading' | 'ready' | 'verified' | 'expired' | 'error'>('loading');
  const [errorDetail, setErrorDetail] = useState('');
  const [manualReloadCount, setManualReloadCount] = useState(0);

  const cleanSiteKey = siteKey.trim();

  useEffect(() => {
    onTokenChangeRef.current('');

    if (!cleanSiteKey) {
      setStatus('error');
      setErrorDetail('管理员尚未配置 Cloudflare Turnstile Site Key，请在后台「系统与 OAuth」中同时配置 Site Key 与 Secret Key。');
      return;
    }

    let cancelled = false;
    setStatus('loading');
    setErrorDetail('');

    loadTurnstileScript()
      .then((api) => {
        if (cancelled || !containerRef.current) return;
        containerRef.current.innerHTML = '';
        const id = api.render(containerRef.current, {
          sitekey: cleanSiteKey,
          theme,
          language: 'zh-cn',
          callback: (token: string) => {
            if (cancelled) return;
            setStatus('verified');
            setErrorDetail('');
            onTokenChangeRef.current(token);
          },
          'expired-callback': () => {
            if (cancelled) return;
            setStatus('expired');
            onTokenChangeRef.current('');
          },
          'timeout-callback': () => {
            if (cancelled) return;
            setStatus('expired');
            onTokenChangeRef.current('');
          },
          'error-callback': (code?: string) => {
            if (cancelled) return;
            setStatus('error');
            setErrorDetail(`Cloudflare Turnstile 加载或校验失败${code ? ` (${code})` : ''}，请检查 Site Key 及 Cloudflare 后台域名白名单配置。`);
            onTokenChangeRef.current('');
          },
        });
        widgetIdRef.current = id;
        setStatus('ready');
      })
      .catch(() => {
        if (cancelled) return;
        setStatus('error');
        setErrorDetail('无法加载 Cloudflare Turnstile 脚本（challenges.cloudflare.com），请检查网络或广告拦截插件后重试。');
      });

    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          // ignore cleanup failure
        }
      }
      widgetIdRef.current = null;
    };
  }, [cleanSiteKey, theme, resetKey, manualReloadCount]);

  const handleRetry = () => {
    onTokenChangeRef.current('');
    if (widgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
        setStatus('ready');
        setErrorDetail('');
        return;
      } catch {
        // fall through
      }
    }
    setManualReloadCount((v) => v + 1);
  };

  return (
    <div className="space-y-2">
      <div
        ref={containerRef}
        className="min-h-[65px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-2 overflow-x-auto"
      />

      <div className="flex items-center justify-between gap-2 text-[11px]">
        {status === 'verified' ? (
          <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-medium">
            <CheckCircle2 className="w-3.5 h-3.5" />
            Cloudflare Turnstile 人机验证已通过
          </span>
        ) : status === 'expired' ? (
          <span className="inline-flex items-center gap-1.5 text-amber-600 dark:text-amber-400">
            <AlertCircle className="w-3.5 h-3.5" />
            验证令牌已过期，请重新验证
          </span>
        ) : status === 'error' ? (
          <span className="inline-flex items-center gap-1.5 text-red-600 dark:text-red-400">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>{errorDetail}</span>
          </span>
        ) : status === 'loading' ? (
          <span className="text-slate-500 dark:text-slate-400">正在加载 Cloudflare Turnstile 验证组件...</span>
        ) : (
          <span className="text-slate-500 dark:text-slate-400">请完成上方 Cloudflare Turnstile 人机验证</span>
        )}

        {cleanSiteKey && (
          <button
            type="button"
            onClick={handleRetry}
            className="inline-flex items-center gap-1 text-slate-500 hover:text-blue-600 dark:hover:text-blue-400 shrink-0"
          >
            <RefreshCw className="w-3 h-3" />
            刷新
          </button>
        )}
      </div>
    </div>
  );
}
