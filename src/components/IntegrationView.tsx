import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Lock,
  PlugZap,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { ConnectionTestResult, IntegrationCredentialState, SystemSettings } from '../types';
import { ApiError, apiRequest } from '../lib/api';
import { formatZonedDateTime } from '../lib/time';
import { GlassConfirmDialog } from './GlassConfirmDialog';
import { GlassDropdown } from './GlassDropdown';

interface IntegrationViewProps {
  settings: SystemSettings;
  onIntegrationUpdated: () => void;
  onToast: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

export function IntegrationView({
  settings,
  onIntegrationUpdated,
  onToast,
}: IntegrationViewProps) {
  const [state, setState] = useState<
    | (IntegrationCredentialState & {
        encryptionAlgorithm?: string;
        encryptionKeySource?: string;
        databaseMode?: string;
      })
    | null
  >(null);
  const [baseUrl, setBaseUrl] = useState('https://api.rentalgate.net/api');
  const [newToken, setNewToken] = useState('');
  const [authScheme, setAuthScheme] = useState<'Bearer' | 'API-Key'>('Bearer');
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmClearTokenOpen, setConfirmClearTokenOpen] = useState(false);
  const [lastTest, setLastTest] = useState<ConnectionTestResult | null>(null);
  const [replaceError, setReplaceError] = useState<string | null>(null);

  const tz = settings.schedule.primaryTimezone;

  const fetchIntegration = useCallback(async () => {
    try {
      const data = await apiRequest<
        IntegrationCredentialState & {
          encryptionAlgorithm?: string;
          encryptionKeySource?: string;
          databaseMode?: string;
        }
      >('/api/integration');
      setState(data);
      setBaseUrl(data.baseUrl);
      if (data.authScheme === 'Bearer' || data.authScheme === 'API-Key') {
        setAuthScheme(data.authScheme);
      }
      setLastTest(data.lastTestResult ?? null);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذر تحميل إعدادات التكامل', 'error');
    }
  }, [onToast]);

  useEffect(() => {
    fetchIntegration();
  }, [fetchIntegration]);

  const handleTestConnection = async () => {
    setTesting(true);
    setReplaceError(null);
    try {
      const res = await apiRequest<{ result: ConnectionTestResult }>('/api/integration/test', {
        method: 'POST',
        body: JSON.stringify({
          baseUrl,
          authScheme,
          ...(newToken.trim() ? { candidateToken: newToken.trim() } : {}),
        }),
      });
      setLastTest(res.result);
      onToast(
        res.result.success
          ? `نجح الاتصال (${res.result.httpStatus} · ${res.result.latencyMs}ms)`
          : res.result.failureReason ?? 'فشل اختبار الاتصال',
        res.result.success ? 'success' : 'error',
      );
      await fetchIntegration();
      onIntegrationUpdated();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذر تنفيذ اختبار الاتصال', 'error');
    } finally {
      setTesting(false);
    }
  };

  const handleSaveToken = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedToken = newToken.trim();
    if (!trimmedToken && !state?.hasToken) {
      setReplaceError('يرجى إدخال التوكن الجديد قبل الحفظ.');
      return;
    }
    setSaving(true);
    setReplaceError(null);
    try {
      const res = await apiRequest<{
        replaced: boolean;
        updatedConfigOnly?: boolean;
        testResult: ConnectionTestResult;
        integration: IntegrationCredentialState;
      }>('/api/integration/token', {
        method: 'POST',
        body: JSON.stringify({
          baseUrl,
          ...(trimmedToken ? { token: trimmedToken } : {}),
          authScheme,
        }),
      });
      setLastTest(res.testResult);
      setNewToken('');
      onToast(
        res.updatedConfigOnly
          ? 'تم التحقق وتحديث إعدادات الاتصال بنجاح'
          : 'تم اختبار التوكن الجديد وتشفيره وحفظه بصورة آمنة',
        'success',
      );
      await fetchIntegration();
      onIntegrationUpdated();
    } catch (err) {
      if (err instanceof ApiError && err.data && typeof err.data === 'object') {
        const d = err.data as { testResult?: ConnectionTestResult; preservedPreviousToken?: boolean };
        if (d.testResult) setLastTest(d.testResult);
        setReplaceError(
          `${err.message}${d.preservedPreviousToken ? ' — تم الاحتفاظ بالتوكن السابق النشط دون أي تأثير على النظام.' : ''}`,
        );
      } else {
        setReplaceError(err instanceof Error ? err.message : 'فشل حفظ إعدادات التكامل');
      }
      onToast('فشل التحقق — لم يتم تغيير الإعدادات السابقة', 'error');
      await fetchIntegration();
    } finally {
      setSaving(false);
    }
  };

  const handleClearToken = async () => {
    try {
      await apiRequest<{ ok: boolean }>('/api/integration/token', { method: 'DELETE' });
      setNewToken('');
      setLastTest(null);
      setReplaceError(null);
      await fetchIntegration();
      onIntegrationUpdated();
      onToast('تم حذف التوكن المحفوظ بنجاح', 'info');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذّر حذف التوكن المحفوظ';
      onToast(msg, 'error');
      throw err;
    }
  };

  const showEphemeralKeyWarning =
    state?.databaseMode === 'postgresql' && state?.encryptionKeySource === 'ephemeral_memory';

  const tokenStatusLabel =
    state?.tokenStatus === 'valid'
      ? 'نشط وصالح'
      : state?.tokenStatus === 'expired'
        ? 'منتهي الصلاحية'
        : state?.tokenStatus === 'invalid'
          ? 'غير صالح / مرفوض'
          : 'غير مهيأ';

  return (
    <div className="space-y-6">
      {showEphemeralKeyWarning && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-800 dark:text-amber-300"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            قاعدة البيانات PostgreSQL متصلة دون تعيين <strong className="font-mono">TOKEN_ENCRYPTION_KEY</strong>. عند إعادة تشغيل الخادم سيتغير مفتاح التشفير المؤقت وقد يتعذر فك التوكن المحفوظ — يُنصح بتعيينه في بيئة التشغيل.
          </span>
        </div>
      )}

      {/* Security & Token Status Summary */}
      <section className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="glass-panel rounded-2xl p-5">
          <div className="text-xs text-zinc-500">حالة التوكن المشفر</div>
          <div className="mt-2 flex items-center gap-2 text-base font-bold">
            {state?.tokenStatus === 'valid' ? (
              <>
                <ShieldCheck className="h-5 w-5 text-emerald-500" />
                <span className="text-emerald-600 dark:text-emerald-400">{tokenStatusLabel}</span>
              </>
            ) : (
              <>
                <ShieldAlert className={`h-5 w-5 ${state?.tokenStatus === 'not_configured' ? 'text-amber-500' : 'text-[#df2531]'}`} />
                <span className={state?.tokenStatus === 'not_configured' ? 'text-amber-600 dark:text-amber-400' : 'text-[#df2531]'}>
                  {tokenStatusLabel}
                </span>
              </>
            )}
          </div>
          <div className="mt-2 font-mono text-xs text-zinc-500">
            البصمة المقنّعة: {state?.maskedToken ?? 'غير مضبوط'}
          </div>
        </div>

        <div className="glass-panel rounded-2xl p-5">
          <div className="text-xs text-zinc-500">آخر اختبار / آخر اتصال ناجح</div>
          <div className="mt-2 space-y-1 text-xs">
            <div className="flex justify-between gap-2">
              <span className="text-zinc-500">آخر اختبار:</span>
              <span className="font-mono font-medium tabular-nums">
                {state?.lastTestedAt ? formatZonedDateTime(state.lastTestedAt, tz) : '—'}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-zinc-500">آخر اتصال ناجح:</span>
              <span className="font-mono font-medium text-emerald-600 tabular-nums dark:text-emerald-400">
                {state?.lastSuccessfulConnectionAt
                  ? formatZonedDateTime(state.lastSuccessfulConnectionAt, tz)
                  : '—'}
              </span>
            </div>
          </div>
        </div>

        <div className="glass-panel rounded-2xl p-5">
          <div className="flex items-center gap-1.5 text-xs text-zinc-500">
            <Lock className="h-3.5 w-3.5" />
            <span>حماية وتشفير التوكن</span>
          </div>
          <div className="mt-2 text-xs leading-relaxed text-zinc-700 dark:text-zinc-300">
            تشفير <strong className="font-mono">{state?.encryptionAlgorithm ?? 'AES-256-GCM'}</strong> على الخادم فقط.
            لا يُرسل التوكن إلى المتصفح ولا يُسجل في Logs أو رسائل الأخطاء.
          </div>
        </div>
      </section>

      {/* Token Management Form + Test Connection Result */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="glass-panel rounded-3xl p-6 lg:col-span-7">
          <div className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-[#df2531]" />
            <h2 className="font-display text-base font-bold text-zinc-950 dark:text-zinc-50">
              إدارة توكن Rental Gate API دون إعادة نشر
            </h2>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-zinc-500">
            يتم التحقق من صلاحية التوكن البديل أولاً عبر الخادم؛ في حال فشل الاختبار يتم رفض الاستبدال والإبقاء على التوكن السابق نشطاً بصورة ذرية.
          </p>

          <form onSubmit={handleSaveToken} className="mt-5 space-y-4">
            <div>
              <label htmlFor="rg-base-url" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Rental Gate API Base URL
              </label>
              <input
                id="rg-base-url"
                type="url"
                dir="ltr"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                required
                className="glass-input mt-1.5 w-full rounded-xl px-3 py-2.5 font-mono text-xs text-slate-900 focus:outline-none dark:text-[#F5F5F5]"
              />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label htmlFor="rg-token-input" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  التوكن الجديد (يُرسل مشفراً للخادم ولا يُعرض مجدداً)
                </label>
                <input
                  id="rg-token-input"
                  type="password"
                  autoComplete="off"
                  dir={newToken ? 'ltr' : 'rtl'}
                  value={newToken}
                  onChange={(e) => setNewToken(e.target.value)}
                  placeholder={
                    state?.hasToken
                      ? 'اتركه فارغاً للاحتفاظ بالتوكن الحالي عند تعديل العنوان أو آلية المصادقة'
                      : 'أدخل توكن Rental Gate API'
                  }
                  className="glass-input mt-1.5 w-full rounded-xl px-3 py-2.5 font-mono text-xs text-slate-900 focus:outline-none dark:text-[#F5F5F5]"
                />
              </div>
              <div>
                <label htmlFor="rg-auth-scheme" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  آلية المصادقة
                </label>
                <div className="mt-1.5">
                  <GlassDropdown<'Bearer' | 'API-Key'>
                    ariaLabel="آلية المصادقة"
                    value={authScheme}
                    onChange={(val) => setAuthScheme(val)}
                    options={[
                      { value: 'Bearer', label: 'Bearer Token' },
                      { value: 'API-Key', label: 'API-Key Header' },
                    ]}
                    triggerClassName="w-full py-2.5 font-mono"
                  />
                </div>
              </div>
            </div>

            {replaceError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-[#df2531]/40 bg-[#df2531]/10 p-3 text-xs text-[#df2531]"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{replaceError}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-[#df2531] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#c51d28] disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                {saving
                  ? 'جاري التحقق والحفظ...'
                  : !newToken.trim() && state?.hasToken
                    ? 'اختبار وحفظ الإعدادات'
                    : 'اختبار وحفظ / استبدال التوكن'}
              </button>
              <button
                type="button"
                disabled={testing || (!newToken.trim() && !state?.hasToken)}
                onClick={handleTestConnection}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-zinc-50 px-4 py-2.5 text-xs font-semibold text-zinc-900 hover:bg-zinc-100 disabled:opacity-60 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 whitespace-nowrap shrink-0"
              >
                <PlugZap className="h-3.5 w-3.5 text-[#df2531]" />
                <span>{testing ? 'جاري اختبار الاتصال...' : 'Test Connection'}</span>
              </button>
              {state?.hasToken && (
                <button
                  type="button"
                  onClick={() => setConfirmClearTokenOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#df2531]/35 bg-[#df2531]/10 px-4 py-2.5 text-xs font-semibold text-[#df2531] transition-colors hover:bg-[#df2531] hover:text-white whitespace-nowrap shrink-0"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>حذف التوكن المحفوظ</span>
                </button>
              )}
            </div>
          </form>

          {/* Refresh Token Policy */}
          <div className="mt-5 border-t border-zinc-200 pt-4 text-xs text-zinc-500 dark:border-zinc-800">
            <strong className="text-zinc-800 dark:text-zinc-200">سياسة تجديد التوكن: </strong>
            {state?.refreshPolicyNote}
          </div>
        </section>

        {/* Connection Test Diagnostics Card */}
        <section className="glass-panel rounded-3xl p-6 lg:col-span-5">
          <h2 className="font-display text-base font-bold text-zinc-950 dark:text-zinc-50">
            نتائج اختبار الاتصال (Test Connection)
          </h2>
          {!lastTest ? (
            <p className="mt-4 text-xs text-zinc-500">اضغط على Test Connection لفحص الاتصال والمصادقة.</p>
          ) : (
            <div className="mt-4 space-y-3 text-xs">
              <div className="flex items-center gap-2 text-sm font-bold">
                {lastTest.success ? (
                  <>
                    <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                    <span className="text-emerald-600 dark:text-emerald-400">نجاح الاتصال والمصادقة</span>
                  </>
                ) : (
                  <>
                    <AlertTriangle className="h-4 w-4 text-[#df2531]" />
                    <span className="text-[#df2531]">فشل الاتصال أو المصادقة</span>
                  </>
                )}
              </div>

              <dl className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 dark:divide-zinc-800/70 dark:border-zinc-800">
                <div className="flex justify-between px-3 py-2">
                  <dt className="text-zinc-500">HTTP Status</dt>
                  <dd className="font-mono font-bold tabular-nums">{lastTest.httpStatus || 'ERR'}</dd>
                </div>
                <div className="flex justify-between px-3 py-2">
                  <dt className="text-zinc-500">زمن الاستجابة</dt>
                  <dd className="font-mono font-semibold tabular-nums">{lastTest.latencyMs} ms</dd>
                </div>
                <div className="flex justify-between px-3 py-2">
                  <dt className="text-zinc-500">حالة المصادقة</dt>
                  <dd className="font-mono">{lastTest.authStatus}</dd>
                </div>
                <div className="flex justify-between px-3 py-2">
                  <dt className="text-zinc-500">وقت الاختبار</dt>
                  <dd className="font-mono tabular-nums">{formatZonedDateTime(lastTest.testedAt, tz, true)}</dd>
                </div>
                <div className="flex justify-between px-3 py-2">
                  <dt className="text-zinc-500">آخر اتصال ناجح</dt>
                  <dd className="font-mono tabular-nums">
                    {state?.lastSuccessfulConnectionAt
                      ? formatZonedDateTime(state.lastSuccessfulConnectionAt, tz)
                      : '—'}
                  </dd>
                </div>
              </dl>

              {lastTest.failureReason && (
                <div className="rounded-lg bg-[#df2531]/10 p-3 text-xs text-[#df2531]">
                  <strong>سبب الفشل: </strong>
                  {lastTest.failureReason}
                </div>
              )}

              <p className="text-[11px] leading-relaxed text-zinc-500">{lastTest.note}</p>
            </div>
          )}
        </section>
      </div>

      {/* Authentication Error Log */}
      <section className="glass-panel rounded-3xl p-5">
        <h3 className="text-sm font-bold text-zinc-950 dark:text-zinc-50">
          سجل أخطاء المصادقة ({state?.authErrors.length ?? 0})
        </h3>
        {!state || state.authErrors.length === 0 ? (
          <p className="mt-2 text-xs text-zinc-500">لا توجد أخطاء مصادقة مسجلة حالياً.</p>
        ) : (
          <ul className="mt-3 divide-y divide-zinc-100 text-xs dark:divide-zinc-800/70">
            {state.authErrors.map((err) => (
              <li key={err.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                <div>
                  <span className="font-mono font-bold text-[#df2531]">
                    {err.httpStatus ? `HTTP ${err.httpStatus}` : 'AUTH'}
                  </span>{' '}
                  <span className="text-zinc-800 dark:text-zinc-200">{err.message}</span>
                </div>
                <span className="font-mono text-zinc-500 tabular-nums">
                  {formatZonedDateTime(err.timestamp, tz, true)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <GlassConfirmDialog
        open={confirmClearTokenOpen}
        onClose={() => setConfirmClearTokenOpen(false)}
        onConfirm={handleClearToken}
        tone="danger"
        title="حذف توكن Rental Gate المحفوظ؟"
        description="سيتم إزالة التوكن المشفر من الخادم وإيقاف السحب المباشر حتى يتم إضافة توكن جديد."
        itemLabel={state?.maskedToken ?? undefined}
        confirmLabel="حذف التوكن"
        cancelLabel="إلغاء"
        loadingLabel="جاري الحذف..."
        successLabel="تم حذف التوكن"
      />
    </div>
  );
}
