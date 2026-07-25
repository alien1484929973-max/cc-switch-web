import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  AlertCircle,
  Eye,
  EyeOff,
  LoaderCircle,
  LockKeyhole,
  ShieldCheck,
} from "lucide-react";
import {
  base64EncodeUtf8,
  buildWebApiUrlWithBase,
  clearWebApiBaseOverride,
  clearWebCredentials,
  getWebApiBase,
  getWebApiBaseValidationError,
  getStoredWebApiBase,
  getStoredWebUsername,
  normalizeWebApiBase,
  setWebApiBaseOverride,
  setWebCredentials,
  WEB_CSRF_STORAGE_KEY,
} from "@/lib/api/adapter";

export interface WebLoginDialogProps {
  open: boolean;
  onLoginSuccess: () => void;
}

export function WebLoginDialog({ open, onLoginSuccess }: WebLoginDialogProps) {
  const [apiBase, setApiBase] = useState("");
  const [apiBaseError, setApiBaseError] = useState<string | null>(null);
  const [username, setUsername] = useState(() => getStoredWebUsername());
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const apiBaseHelperId = "cc-switch-web-api-base-helper";
  const apiBaseErrorId = "cc-switch-web-api-base-error";

  useEffect(() => {
    if (!open) return;
    setApiBase(getStoredWebApiBase() ?? "");
    setApiBaseError(null);
    setUsername(getStoredWebUsername());
    setPassword("");
    setRemember(true);
    setShowPassword(false);
    setError(null);
    setIsSubmitting(false);
  }, [open]);

  const handleClearApiBase = useCallback(() => {
    setApiBase("");
    setApiBaseError(null);
    clearWebApiBaseOverride();
  }, []);

  const handleLogin = useCallback(async () => {
    if (isSubmitting) return;

    const trimmedUsername = username.trim();
    if (!trimmedUsername) {
      setError("请输入用户名");
      return;
    }
    const trimmedPassword = password.trim();
    if (!trimmedPassword) {
      setError("请输入密码");
      return;
    }

    const apiBaseValidationError = getWebApiBaseValidationError(apiBase);
    if (apiBaseValidationError) {
      setApiBaseError(apiBaseValidationError);
      setError(null);
      return;
    }
    setApiBaseError(null);

    setIsSubmitting(true);
    setError(null);

    try {
      const encoded = base64EncodeUtf8(`${trimmedUsername}:${trimmedPassword}`);
      const normalizedApiBase = normalizeWebApiBase(apiBase);
      const previousApiBase = getStoredWebApiBase();
      const nextApiBase = normalizedApiBase ?? null;
      const effectiveApiBase = normalizedApiBase ?? getWebApiBase();
      const response = await fetch(
        buildWebApiUrlWithBase(effectiveApiBase, "/settings"),
        {
          method: "GET",
          credentials: "include",
          headers: {
            Accept: "application/json",
            Authorization: `Basic ${encoded}`,
          },
        },
      );

      if (response.ok) {
        if ((previousApiBase ?? null) !== nextApiBase) {
          clearWebCredentials();
        }
        if (normalizedApiBase) {
          setWebApiBaseOverride(normalizedApiBase);
        } else {
          clearWebApiBaseOverride();
        }
        setWebCredentials(
          trimmedUsername,
          trimmedPassword,
          normalizedApiBase ?? getWebApiBase(),
          remember,
        );
        try {
          const tokenResponse = await fetch(
            buildWebApiUrlWithBase(effectiveApiBase, "/system/csrf-token"),
            {
              method: "GET",
              credentials: "include",
              headers: {
                Accept: "application/json",
                Authorization: `Basic ${encoded}`,
              },
            },
          );
          if (tokenResponse.ok) {
            const data = (await tokenResponse.json()) as {
              csrfToken?: string | null;
            };
            if (data?.csrfToken) {
              window.sessionStorage?.setItem(
                WEB_CSRF_STORAGE_KEY,
                data.csrfToken,
              );
            } else {
              window.sessionStorage?.removeItem(WEB_CSRF_STORAGE_KEY);
            }
          }
        } catch {
          // ignore
        }
        onLoginSuccess();
        return;
      }

      if (response.status === 401) {
        setError("用户名或密码错误");
        return;
      }

      const detail = (await response.text())?.trim();
      setError(detail || `登录失败（${response.status}）`);
    } catch (e) {
      setError((e as Error)?.message || "网络错误");
    } finally {
      setIsSubmitting(false);
    }
  }, [apiBase, isSubmitting, onLoginSuccess, password, remember, username]);

  if (!open) return null;

  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden bg-slate-950 px-4 py-10 text-slate-950 dark:text-slate-950">
      <div className="pointer-events-none absolute inset-0">
        <div className="absolute -left-32 -top-32 h-80 w-80 rounded-full bg-cyan-500/20 blur-3xl" />
        <div className="absolute -bottom-40 -right-24 h-96 w-96 rounded-full bg-indigo-500/25 blur-3xl" />
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_center,rgba(255,255,255,0.06)_1px,transparent_1px)] [background-size:24px_24px]" />
      </div>

      <section className="relative w-full max-w-md overflow-hidden rounded-3xl border border-white/70 bg-white/95 shadow-2xl shadow-black/30 backdrop-blur-xl">
        <div className="px-7 pb-3 pt-8 sm:px-9">
          <div className="mb-6 flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-950 text-white shadow-lg shadow-slate-950/20">
            <ShieldCheck className="h-6 w-6" aria-hidden="true" />
          </div>
          <p className="mb-2 text-xs font-semibold uppercase tracking-[0.22em] text-indigo-600">
            CC Switch
          </p>
          <h1 className="text-3xl font-semibold tracking-tight">欢迎回来</h1>
          <p className="mt-2 text-sm leading-6 text-slate-500">
            登录后继续管理你的 AI 服务配置
          </p>
        </div>

        <form
          className="space-y-5 px-7 pb-8 pt-4 sm:px-9"
          onSubmit={(e) => {
            e.preventDefault();
            void handleLogin();
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="cc-switch-web-username" className="text-slate-700">
              用户名
            </Label>
            <div className="relative">
              <LockKeyhole className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <Input
                id="cc-switch-web-username"
                name="username"
                type="text"
                autoComplete="username"
                autoFocus
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value);
                  if (error) setError(null);
                }}
                disabled={isSubmitting}
                className="h-11 border-slate-200 bg-slate-50 pl-10 text-slate-950 focus-visible:ring-indigo-500"
              />
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="cc-switch-web-password" className="text-slate-700">
              密码
            </Label>
            <div className="relative">
              <Input
                id="cc-switch-web-password"
                name="password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (error) setError(null);
                }}
                disabled={isSubmitting}
                className="h-11 border-slate-200 bg-slate-50 pr-11 text-slate-950 focus-visible:ring-indigo-500"
              />
              <button
                type="button"
                onClick={() => setShowPassword((visible) => !visible)}
                disabled={isSubmitting}
                className="absolute right-3 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 transition hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                aria-label={showPassword ? "隐藏密码" : "显示密码"}
              >
                {showPassword ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>

          <label className="flex cursor-pointer items-start gap-3 text-sm text-slate-600">
            <input
              type="checkbox"
              checked={remember}
              onChange={(event) => setRemember(event.target.checked)}
              disabled={isSubmitting}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-indigo-600"
            />
            <span>
              <span className="font-medium text-slate-700">保持登录</span>
              <span className="mt-0.5 block text-xs text-slate-400">
                下次打开无需重新输入，仅建议在可信设备上开启
              </span>
            </span>
          </label>

          {error ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-sm text-red-700"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          ) : null}

          <Button
            type="submit"
            disabled={isSubmitting}
            className="h-11 w-full bg-slate-950 text-white shadow-lg shadow-slate-950/15 transition hover:bg-indigo-700"
          >
            {isSubmitting ? (
              <>
                <LoaderCircle className="mr-2 h-4 w-4 animate-spin" />
                正在登录...
              </>
            ) : (
              "登录"
            )}
          </Button>

          <details className="group rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm">
            <summary className="cursor-pointer select-none font-medium text-slate-600 marker:text-slate-400">
              高级设置
            </summary>
            <div className="mt-4 space-y-2 border-t border-slate-200 pt-4">
              <Label
                htmlFor="cc-switch-web-api-base"
                className="text-slate-700"
              >
                API 地址 (可选)
              </Label>
              <div className="flex items-center gap-2">
                <Input
                  id="cc-switch-web-api-base"
                  name="apiBase"
                  type="text"
                  autoComplete="url"
                  inputMode="url"
                  placeholder={getWebApiBase()}
                  value={apiBase}
                  onChange={(e) => {
                    setApiBase(e.target.value);
                    if (apiBaseError) setApiBaseError(null);
                  }}
                  aria-describedby={`${apiBaseHelperId}${
                    apiBaseError ? ` ${apiBaseErrorId}` : ""
                  }`}
                  aria-invalid={apiBaseError ? "true" : undefined}
                  disabled={isSubmitting}
                  className="h-10 flex-1 border-slate-200 bg-white text-slate-950"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={handleClearApiBase}
                  disabled={isSubmitting || !apiBase}
                  className="text-slate-600"
                >
                  清除
                </Button>
              </div>
              <p
                id={apiBaseHelperId}
                className="text-xs leading-5 text-slate-400"
              >
                留空使用当前站点的默认 API 地址。
              </p>
              {apiBaseError ? (
                <p id={apiBaseErrorId} className="text-xs text-red-600">
                  {apiBaseError}
                </p>
              ) : null}
            </div>
          </details>
        </form>
      </section>
    </main>
  );
}

export default WebLoginDialog;
