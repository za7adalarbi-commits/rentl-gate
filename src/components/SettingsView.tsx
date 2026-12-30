import { useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Bell,
  Clock,
  HeartPulse,
  Lock,
  Palette,
  PhoneCall,
  PlugZap,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import type { SystemSettings } from '../types';
import { apiRequest, setSessionToken } from '../lib/api';
import { DEFAULT_CALLING_SETTINGS, formatCallNumber } from '../lib/phone';
import { DESIGN_TOKENS } from '../lib/plainArabic';
import { IntegrationView } from './IntegrationView';

type SettingsTab =
  | 'appearance'
  | 'notifications'
  | 'schedule'
  | 'calling'
  | 'integration'
  | 'sync'
  | 'security'
  | 'health';

export const DEFAULT_SYSTEM_SETTINGS: SystemSettings = {
  general: {
    systemName: 'TOP GUN',
    theme: 'dark',
    primaryColor: '#df2531',
    fontSize: 'md',
    tableDensity: 'comfortable',
    glassIntensity: 'medium',
    reduceMotion: false,
    defaultPageSize: 25,
    dashboardCardOrder: [
      'todayBookings',
      'created',
      'pending',
      'todayPickups',
      'todayDropoffs',
      'overdue',
      'autoExtended',
    ],
    dashboardHiddenCards: [],
  },
  schedule: {
    reminderLeadMinutes: 5,
    weekStartDay: 0,
    primaryTimezone: 'Asia/Riyadh',
    secondaryTimezone: 'Africa/Cairo',
    timezoneDisplay: 'both',
    clockFormat: '12h',
    localAutoExtensionEnabled: false,
    localAutoExtensionGraceMinutes: 30,
  },
  calling: { ...DEFAULT_CALLING_SETTINGS },
  sync: {
    intervalSeconds: 60,
    batchSize: 50,
    maxRetries: 3,
    timeoutMs: 8000,
    retryBackoffBaseMs: 1000,
    autoSyncEnabled: true,
  },
  notifications: {
    soundEnabled: true,
    desktopEnabled: false,
    webPushEnabled: false,
    refreshIntervalSeconds: 10,
  },
  monitor: {
    visibleCards: [
      'overdue',
      'todayPickups',
      'todayDropoffs',
      'pending',
      'autoExtended',
      'upcoming',
      'extensions',
      'systemStatus',
    ],
    cardOrder: [
      'overdue',
      'todayPickups',
      'todayDropoffs',
      'pending',
      'autoExtended',
      'upcoming',
      'extensions',
      'systemStatus',
    ],
    cardSize: 'normal',
    upcomingCount: 6,
    radarRangeHours: 24,
    radarSpeed: 'normal',
    radarEffectsEnabled: true,
  },
};

const DASHBOARD_CARD_LABELS: Record<string, string> = {
  todayBookings: 'حجوزات اليوم',
  created: 'الحجوزات الجديدة',
  pending: 'الحجوزات المعلقة',
  todayPickups: 'استلام اليوم',
  todayDropoffs: 'تسليم اليوم',
  overdue: 'الحجوزات المتأخرة',
  autoExtended: 'الحجوزات الممددة',
};

interface SettingsViewProps {
  settings: SystemSettings;
  onUpdateSettings: (partial: Partial<SystemSettings>) => Promise<void>;
  hasAdminPassword: boolean;
  onAuthChanged: () => void;
  onIntegrationUpdated: () => void;
  onOpenSyncLogs: () => void;
  onOpenHealth: () => void;
  onToast: (message: string, tone?: 'success' | 'error' | 'info') => void;
  initialTab?: SettingsTab;
}

const SETTINGS_TABS: Array<{ key: SettingsTab; label: string; icon: typeof Palette }> = [
  { key: 'appearance', label: 'المظهر', icon: Palette },
  { key: 'notifications', label: 'التنبيهات', icon: Bell },
  { key: 'schedule', label: 'المواعيد', icon: Clock },
  { key: 'calling', label: 'الاتصال', icon: PhoneCall },
  { key: 'integration', label: 'تكامل Rental Gate', icon: PlugZap },
  { key: 'sync', label: 'المزامنة', icon: RefreshCw },
  { key: 'security', label: 'الحساب والأمان', icon: Lock },
  { key: 'health', label: 'صحة النظام', icon: HeartPulse },
];

export function SettingsView({
  settings,
  onUpdateSettings,
  hasAdminPassword,
  onAuthChanged,
  onIntegrationUpdated,
  onOpenSyncLogs,
  onOpenHealth,
  onToast,
  initialTab = 'appearance',
}: SettingsViewProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [testPhoneInput, setTestPhoneInput] = useState('+966501234567');
  const [newPasscode, setNewPasscode] = useState('');
  const [savingAuth, setSavingAuth] = useState(false);

  const livePhoneResult = formatCallNumber(testPhoneInput, settings.calling);

  const handleClaimPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPasscode.length < 6) {
      onToast('كلمة المرور يجب أن تكون 6 أحرف على الأقل', 'error');
      return;
    }
    setSavingAuth(true);
    try {
      const res = await apiRequest<{ token: string }>('/api/auth/claim', {
        method: 'POST',
        body: JSON.stringify({ password: newPasscode }),
      });
      setSessionToken(res.token);
      setNewPasscode('');
      onToast('تم تفعيل حماية الجلسة وكلمة مرور المشغل بنجاح', 'success');
      onAuthChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذّر تفعيل الحماية', 'error');
    } finally {
      setSavingAuth(false);
    }
  };

  const handleResetDefaults = async () => {
    await onUpdateSettings(DEFAULT_SYSTEM_SETTINGS);
    onToast('تمت استعادة جميع الإعدادات الافتراضية بنجاح', 'success');
  };

  return (
    <div className="space-y-6">
      {/* Header + Reset to Defaults */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-xl font-bold text-zinc-950 dark:text-zinc-50">
            إعدادات النظام
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            تُطبّق جميع التغييرات فوراً دون الحاجة لإعادة تشغيل المنصة.
          </p>
        </div>

        <button
          type="button"
          onClick={handleResetDefaults}
          className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3.5 py-2 text-xs font-semibold text-zinc-700 hover:border-[#df2531] hover:text-[#df2531] dark:border-zinc-800 dark:bg-[#111114] dark:text-zinc-300"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          <span>استعادة الإعدادات الافتراضية</span>
        </button>
      </div>

      {/* 8 Structured Tabs (§26.8) */}
      <nav aria-label="أقسام الإعدادات" className="flex flex-wrap items-center gap-1.5">
        {SETTINGS_TABS.map((item) => {
          const Icon = item.icon;
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                active
                  ? 'bg-[var(--brand-primary)] text-white'
                  : 'border border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-[#111114] dark:text-zinc-300'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Embedded Integration View renders full width */}
      {tab === 'integration' ? (
        <IntegrationView
          settings={settings}
          onIntegrationUpdated={onIntegrationUpdated}
          onToast={onToast}
        />
      ) : (
        <div className="glass-panel rounded-3xl p-6">
          {/* 1. APPEARANCE + LIVE PREVIEW */}
          {tab === 'appearance' && (
            <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
              <div className="space-y-5 lg:col-span-7">
                <h3 className="font-display text-base font-bold text-zinc-950 dark:text-zinc-50">
                  المظهر والهوية البصرية
                </h3>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="sys-name" className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                      اسم المنصة
                    </label>
                    <input
                      id="sys-name"
                      type="text"
                      value={settings.general.systemName}
                      onChange={(e) =>
                        onUpdateSettings({ general: { ...settings.general, systemName: e.target.value } })
                      }
                      className="mt-1.5 w-full glass-input rounded-xl px-3 py-2 text-sm text-slate-900 dark:text-[#F5F5F5]"
                    />
                  </div>

                  <div>
                    <label htmlFor="sys-theme" className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                      نمط الألوان
                    </label>
                    <select
                      id="sys-theme"
                      value={settings.general.theme}
                      onChange={(e) =>
                        onUpdateSettings({
                          general: { ...settings.general, theme: e.target.value as 'dark' | 'light' },
                        })
                      }
                      className="mt-1.5 w-full glass-input rounded-xl px-3 py-2 text-sm text-slate-900 dark:text-[#F5F5F5]"
                    >
                      <option value="dark">داكن (مريح للمتابعة المستمرة)</option>
                      <option value="light">فاتح (واضح للعمل النهاري)</option>
                    </select>
                  </div>

                  <div>
                    <label htmlFor="sys-font-size" className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                      حجم الخط
                    </label>
                    <select
                      id="sys-font-size"
                      value={settings.general.fontSize}
                      onChange={(e) =>
                        onUpdateSettings({
                          general: { ...settings.general, fontSize: e.target.value as 'sm' | 'md' | 'lg' },
                        })
                      }
                      className="mt-1.5 w-full glass-input rounded-xl px-3 py-2 text-sm text-slate-900 dark:text-[#F5F5F5]"
                    >
                      <option value="sm">صغير</option>
                      <option value="md">متوسط (افتراضي)</option>
                      <option value="lg">كبير</option>
                    </select>
                  </div>

                  <div>
                    <label htmlFor="sys-density" className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                      كثافة الجداول
                    </label>
                    <select
                      id="sys-density"
                      value={settings.general.tableDensity}
                      onChange={(e) =>
                        onUpdateSettings({
                          general: {
                            ...settings.general,
                            tableDensity: e.target.value as 'compact' | 'comfortable',
                          },
                        })
                      }
                      className="mt-1.5 w-full glass-input rounded-xl px-3 py-2 text-sm text-slate-900 dark:text-[#F5F5F5]"
                    >
                      <option value="comfortable">مريحة</option>
                      <option value="compact">مكثفة</option>
                    </select>
                  </div>
                </div>

                {/* Primary Accent Color Picker */}
                <div>
                  <span className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                    اللون المميز للنظام
                  </span>
                  <div className="mt-2 flex flex-wrap items-center gap-2.5">
                    {DESIGN_TOKENS.accentPresets.map((preset) => {
                      const active = settings.general.primaryColor.toLowerCase() === preset.value.toLowerCase();
                      return (
                        <button
                          key={preset.value}
                          type="button"
                          onClick={() =>
                            onUpdateSettings({
                              general: { ...settings.general, primaryColor: preset.value },
                            })
                          }
                          className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                            active
                              ? 'border-zinc-900 bg-zinc-100 text-zinc-950 dark:border-white dark:bg-zinc-800 dark:text-white'
                              : 'border-zinc-200 text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300'
                          }`}
                        >
                          <span
                            className="h-3.5 w-3.5 rounded-full"
                            style={{ backgroundColor: preset.value }}
                          />
                          <span>{preset.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="sys-glass" className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                      شدة تأثير الزجاج (Glass Intensity)
                    </label>
                    <select
                      id="sys-glass"
                      value={settings.general.glassIntensity ?? 'medium'}
                      onChange={(e) =>
                        onUpdateSettings({
                          general: {
                            ...settings.general,
                            glassIntensity: e.target.value as 'subtle' | 'medium' | 'high',
                          },
                        })
                      }
                      className="mt-1.5 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm dark:border-white/10 dark:bg-[#11141b]"
                    >
                      <option value="subtle">خفيف</option>
                      <option value="medium">متوسط (متوازن)</option>
                      <option value="high">قوي (عمق بصري عالٍ)</option>
                    </select>
                  </div>

                  <div>
                    <label htmlFor="sys-page-size" className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                      عدد السجلات الافتراضي في جدول الحجوزات
                    </label>
                    <select
                      id="sys-page-size"
                      value={settings.general.defaultPageSize ?? 25}
                      onChange={(e) =>
                        onUpdateSettings({
                          general: {
                            ...settings.general,
                            defaultPageSize: Number(e.target.value) || 25,
                          },
                        })
                      }
                      className="mt-1.5 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm dark:border-white/10 dark:bg-[#11141b]"
                    >
                      {[10, 25, 50, 100, 200].map((n) => (
                        <option key={n} value={n}>
                          {n} سجل
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Dashboard Card Visibility & Order */}
                <div className="space-y-2 border-t border-zinc-200/70 pt-4 dark:border-white/10">
                  <div className="flex items-center justify-between gap-2">
                    <span className="block text-xs font-semibold text-zinc-700 dark:text-zinc-200">
                      بطاقات مركز القيادة (الظهور والترتيب)
                    </span>
                    <span className="text-[10px] text-zinc-500">
                      استخدم الأسهم لإعادة ترتيب البطاقات
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {(() => {
                      const allKeys = Object.keys(DASHBOARD_CARD_LABELS);
                      const configured = (settings.general.dashboardCardOrder ?? []).filter(
                        (k) => k in DASHBOARD_CARD_LABELS,
                      );
                      const orderedKeys = [
                        ...configured,
                        ...allKeys.filter((k) => !configured.includes(k)),
                      ];
                      const moveDashboardCard = (index: number, delta: -1 | 1) => {
                        const target = index + delta;
                        if (target < 0 || target >= orderedKeys.length) return;
                        const next = [...orderedKeys];
                        const [item] = next.splice(index, 1);
                        next.splice(target, 0, item);
                        onUpdateSettings({
                          general: { ...settings.general, dashboardCardOrder: next },
                        });
                      };

                      return orderedKeys.map((key, idx) => {
                        const label = DASHBOARD_CARD_LABELS[key];
                        const hidden = (settings.general.dashboardHiddenCards ?? []).includes(key);
                        return (
                          <div
                            key={key}
                            className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs transition-colors ${
                              hidden
                                ? 'border-zinc-200/50 bg-zinc-50/40 text-zinc-400 dark:border-white/5 dark:bg-white/[0.02] dark:text-zinc-500'
                                : 'border-zinc-200/80 bg-white/50 text-zinc-800 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-100'
                            }`}
                          >
                            <label className="inline-flex cursor-pointer items-center gap-1.5">
                              <input
                                type="checkbox"
                                checked={!hidden}
                                onChange={() => {
                                  const prevHidden = settings.general.dashboardHiddenCards ?? [];
                                  const nextHidden = hidden
                                    ? prevHidden.filter((k) => k !== key)
                                    : [...prevHidden, key];
                                  onUpdateSettings({
                                    general: { ...settings.general, dashboardHiddenCards: nextHidden },
                                  });
                                }}
                                className="accent-[var(--brand-primary)]"
                              />
                              <span>{label}</span>
                            </label>
                            <div className="mr-0.5 flex items-center gap-0.5 border-r border-zinc-200/70 pr-1 dark:border-white/10">
                              <button
                                type="button"
                                disabled={idx === 0}
                                aria-label={`تحريك بطاقة ${label} يميناً`}
                                onClick={() => moveDashboardCard(idx, -1)}
                                className="rounded p-0.5 text-zinc-400 hover:bg-zinc-200/60 hover:text-zinc-900 disabled:opacity-25 dark:hover:bg-white/10 dark:hover:text-white"
                              >
                                <ArrowRight className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === orderedKeys.length - 1}
                                aria-label={`تحريك بطاقة ${label} يساراً`}
                                onClick={() => moveDashboardCard(idx, 1)}
                                className="rounded p-0.5 text-zinc-400 hover:bg-zinc-200/60 hover:text-zinc-900 disabled:opacity-25 dark:hover:bg-white/10 dark:hover:text-white"
                              >
                                <ArrowLeft className="h-3 w-3" />
                              </button>
                            </div>
                          </div>
                        );
                      });
                    })()}
                  </div>
                </div>

                <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-zinc-200 p-3.5 text-sm dark:border-white/10">
                  <input
                    type="checkbox"
                    checked={settings.general.reduceMotion}
                    onChange={(e) =>
                      onUpdateSettings({
                        general: { ...settings.general, reduceMotion: e.target.checked },
                      })
                    }
                    className="h-4 w-4 accent-[var(--brand-primary)]"
                  />
                  <div>
                    <div className="font-medium text-zinc-900 dark:text-zinc-100">تقليل الحركة والمؤثرات</div>
                    <div className="text-xs text-zinc-500">يخفف الانتقالات ودوران الرادار لتجربة أهدأ.</div>
                  </div>
                </label>
              </div>

              {/* Live Preview Card */}
              <div className="lg:col-span-5">
                <div className="text-xs font-semibold text-zinc-500">معاينة فورية للمظهر</div>
                <div
                  className={`mt-2 rounded-2xl border p-5 transition-colors ${
                    settings.general.theme === 'dark'
                      ? 'border-zinc-800 bg-[#0d0d10] text-zinc-100'
                      : 'border-zinc-200 bg-zinc-50 text-zinc-900'
                  }`}
                >
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-display text-sm font-extrabold">
                      {settings.general.systemName || 'TOP GUN'}
                    </span>
                    <span
                      className="rounded-lg px-2.5 py-1 text-[11px] font-semibold text-white"
                      style={{ backgroundColor: settings.general.primaryColor }}
                    >
                      إجراء رئيسي
                    </span>
                  </div>
                  <div
                    className={`mt-4 rounded-xl border ${
                      settings.general.tableDensity === 'compact' ? 'p-3 text-xs' : 'p-4 text-sm'
                    } ${
                      settings.general.theme === 'dark'
                        ? 'border-zinc-800 bg-[#141418]'
                        : 'border-zinc-200 bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span dir="ltr" className="font-mono font-bold">#RG-88421</span>
                      <span style={{ color: settings.general.primaryColor }} className="text-xs font-semibold">
                        يحتاج متابعة
                      </span>
                    </div>
                    <div className="mt-1 text-xs opacity-70">
                      معاينة حجم الخط ({settings.general.fontSize === 'sm' ? 'صغير' : settings.general.fontSize === 'lg' ? 'كبير' : 'متوسط'}) وكثافة الصفوف ({settings.general.tableDensity === 'compact' ? 'مكثفة' : 'مريحة'}).
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* 2. NOTIFICATIONS */}
          {tab === 'notifications' && (
            <div className="max-w-2xl space-y-5">
              <h3 className="font-display text-base font-bold text-zinc-950 dark:text-zinc-50">
                تفضيلات التنبيهات
              </h3>
              <label className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-zinc-200 p-4 dark:border-zinc-800">
                <div>
                  <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">الأصوات التنبيهية</div>
                  <div className="text-xs text-zinc-500">تشغيل نغمة خفيفة عند وصول تنبيه جديد أو عاجل.</div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.notifications.soundEnabled}
                  onChange={(e) =>
                    onUpdateSettings({
                      notifications: { ...settings.notifications, soundEnabled: e.target.checked },
                    })
                  }
                  className="h-4 w-4 accent-[var(--brand-primary)]"
                />
              </label>

              <div>
                <label htmlFor="refresh-sec" className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                  تحديث شاشة المتابعة كل (ثانية)
                </label>
                <input
                  id="refresh-sec"
                  type="number"
                  min={5}
                  max={120}
                  value={settings.notifications.refreshIntervalSeconds}
                  onChange={(e) =>
                    onUpdateSettings({
                      notifications: {
                        ...settings.notifications,
                        refreshIntervalSeconds: Math.max(5, Number(e.target.value) || 10),
                      },
                    })
                  }
                  className="mt-1.5 w-40 glass-input rounded-xl px-3 py-2 font-mono text-sm text-slate-900 dark:text-[#F5F5F5]"
                />
              </div>
            </div>
          )}

          {/* 3. SCHEDULE */}
          {tab === 'schedule' && (
            <div className="max-w-2xl space-y-5">
              <h3 className="font-display text-base font-bold text-zinc-950 dark:text-zinc-50">
                التوقيت والمواعيد
              </h3>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="tz-primary" className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                    المنطقة الزمنية الأساسية
                  </label>
                  <select
                    id="tz-primary"
                    value={settings.schedule.primaryTimezone}
                    onChange={(e) =>
                      onUpdateSettings({
                        schedule: { ...settings.schedule, primaryTimezone: e.target.value },
                      })
                    }
                    className="mt-1.5 w-full glass-input rounded-xl px-3 py-2 text-sm text-slate-900 dark:text-[#F5F5F5]"
                  >
                    <option value="Asia/Riyadh">توقيت الرياض (السعودية)</option>
                    <option value="Africa/Cairo">توقيت القاهرة (مصر)</option>
                    <option value="Asia/Dubai">توقيت دبي (الإمارات)</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="tz-secondary" className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                    المنطقة الزمنية الإضافية
                  </label>
                  <select
                    id="tz-secondary"
                    value={settings.schedule.secondaryTimezone}
                    onChange={(e) =>
                      onUpdateSettings({
                        schedule: { ...settings.schedule, secondaryTimezone: e.target.value },
                      })
                    }
                    className="mt-1.5 w-full glass-input rounded-xl px-3 py-2 text-sm text-slate-900 dark:text-[#F5F5F5]"
                  >
                    <option value="Africa/Cairo">توقيت القاهرة (مصر)</option>
                    <option value="Asia/Riyadh">توقيت الرياض (السعودية)</option>
                    <option value="UTC">التوقيت العالمي (UTC)</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="lead-mins" className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                    التذكير قبل الموعد (دقائق)
                  </label>
                  <input
                    id="lead-mins"
                    type="number"
                    min={1}
                    max={120}
                    value={settings.schedule.reminderLeadMinutes}
                    onChange={(e) =>
                      onUpdateSettings({
                        schedule: {
                          ...settings.schedule,
                          reminderLeadMinutes: Math.max(1, Number(e.target.value) || 5),
                        },
                      })
                    }
                    className="mt-1.5 w-full glass-input rounded-xl px-3 py-2 font-mono text-sm text-slate-900 dark:text-[#F5F5F5]"
                  />
                </div>
                <div>
                  <label htmlFor="week-start" className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                    بداية الأسبوع في التقويم
                  </label>
                  <select
                    id="week-start"
                    value={settings.schedule.weekStartDay}
                    onChange={(e) =>
                      onUpdateSettings({
                        schedule: {
                          ...settings.schedule,
                          weekStartDay: Number(e.target.value) as 0 | 1 | 6,
                        },
                      })
                    }
                    className="mt-1.5 w-full glass-input rounded-xl px-3 py-2 text-sm text-slate-900 dark:text-[#F5F5F5]"
                  >
                    <option value={0}>الأحد</option>
                    <option value={6}>السبت</option>
                    <option value={1}>الإثنين</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="tz-display" className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                    عرض التوقيت
                  </label>
                  <select
                    id="tz-display"
                    value={settings.schedule.timezoneDisplay ?? 'both'}
                    onChange={(e) =>
                      onUpdateSettings({
                        schedule: {
                          ...settings.schedule,
                          timezoneDisplay: e.target.value as 'both' | 'riyadh' | 'cairo',
                        },
                      })
                    }
                    className="mt-1.5 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm dark:border-white/10 dark:bg-[#11141b]"
                  >
                    <option value="both">السعودية + مصر معاً</option>
                    <option value="riyadh">توقيت السعودية فقط</option>
                    <option value="cairo">توقيت مصر فقط</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="clock-format" className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                    صيغة الساعة
                  </label>
                  <select
                    id="clock-format"
                    value={settings.schedule.clockFormat ?? '24h'}
                    onChange={(e) =>
                      onUpdateSettings({
                        schedule: {
                          ...settings.schedule,
                          clockFormat: e.target.value as '12h' | '24h',
                        },
                      })
                    }
                    className="mt-1.5 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm dark:border-white/10 dark:bg-[#11141b]"
                  >
                    <option value="24h">24 ساعة</option>
                    <option value="12h">12 ساعة (ص / م)</option>
                  </select>
                </div>
              </div>

              {/* Monitor & Radar Quick Settings */}
              <div className="space-y-4 border-t border-zinc-200/70 pt-5 dark:border-white/10">
                <h4 className="font-display text-sm font-bold text-zinc-900 dark:text-white">
                  إعدادات شاشة المراقبة والرادار
                </h4>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div>
                    <label htmlFor="radar-range" className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                      نطاق الرادار (ساعات)
                    </label>
                    <select
                      id="radar-range"
                      value={settings.monitor?.radarRangeHours ?? 24}
                      onChange={(e) =>
                        onUpdateSettings({
                          monitor: {
                            ...(settings.monitor ?? DEFAULT_SYSTEM_SETTINGS.monitor!),
                            radarRangeHours: Number(e.target.value),
                          },
                        })
                      }
                      className="mt-1.5 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm dark:border-white/10 dark:bg-[#11141b]"
                    >
                      <option value={6}>6 ساعات</option>
                      <option value={12}>12 ساعة</option>
                      <option value={24}>24 ساعة</option>
                      <option value={72}>3 أيام</option>
                      <option value={168}>أسبوع</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="radar-speed" className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                      سرعة مسح الرادار
                    </label>
                    <select
                      id="radar-speed"
                      value={settings.monitor?.radarSpeed ?? 'normal'}
                      onChange={(e) =>
                        onUpdateSettings({
                          monitor: {
                            ...(settings.monitor ?? DEFAULT_SYSTEM_SETTINGS.monitor!),
                            radarSpeed: e.target.value as 'slow' | 'normal' | 'fast',
                          },
                        })
                      }
                      className="mt-1.5 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm dark:border-white/10 dark:bg-[#11141b]"
                    >
                      <option value="slow">هادئة</option>
                      <option value="normal">متوازنة</option>
                      <option value="fast">سريعة</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="upcoming-cnt" className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                      عدد المواعيد بالمراقبة
                    </label>
                    <input
                      id="upcoming-cnt"
                      type="number"
                      min={3}
                      max={15}
                      value={settings.monitor?.upcomingCount ?? 6}
                      onChange={(e) =>
                        onUpdateSettings({
                          monitor: {
                            ...(settings.monitor ?? DEFAULT_SYSTEM_SETTINGS.monitor!),
                            upcomingCount: Math.max(3, Math.min(15, Number(e.target.value) || 6)),
                          },
                        })
                      }
                      className="mt-1.5 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 font-mono text-sm dark:border-white/10 dark:bg-[#11141b]"
                    />
                  </div>
                </div>
              </div>

              <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-zinc-200 p-3.5 text-sm dark:border-zinc-800">
                <input
                  type="checkbox"
                  checked={settings.schedule.localAutoExtensionEnabled}
                  onChange={(e) =>
                    onUpdateSettings({
                      schedule: { ...settings.schedule, localAutoExtensionEnabled: e.target.checked },
                    })
                  }
                  className="h-4 w-4 accent-[var(--brand-primary)]"
                />
                <div>
                  <div className="font-medium text-zinc-900 dark:text-zinc-100">تفعيل التمديد المحلي الاختياري</div>
                  <div className="text-xs text-zinc-500">مغلق افتراضياً — الأولوية دائماً للبيانات القادمة من المصدر.</div>
                </div>
              </label>
            </div>
          )}

          {/* 4. CALLING */}
          {tab === 'calling' && (
            <div className="max-w-2xl space-y-5">
              <h3 className="font-display text-base font-bold text-zinc-950 dark:text-zinc-50">
                إعدادات الاتصال المباشر
              </h3>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <label htmlFor="dial-prefix" className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                    بادئة الخروج (الافتراضي 9)
                  </label>
                  <input
                    id="dial-prefix"
                    type="text"
                    maxLength={4}
                    value={settings.calling.dialPrefix}
                    onChange={(e) =>
                      onUpdateSettings({ calling: { ...settings.calling, dialPrefix: e.target.value } })
                    }
                    className="mt-1.5 w-full glass-input rounded-xl px-3 py-2 font-mono text-sm text-slate-900 dark:text-[#F5F5F5]"
                  />
                </div>
                <div>
                  <label htmlFor="sa-prefix" className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                    بادئة الرقم السعودي
                  </label>
                  <input
                    id="sa-prefix"
                    type="text"
                    maxLength={4}
                    value={settings.calling.saudiLocalPrefix}
                    onChange={(e) =>
                      onUpdateSettings({ calling: { ...settings.calling, saudiLocalPrefix: e.target.value } })
                    }
                    className="mt-1.5 w-full glass-input rounded-xl px-3 py-2 font-mono text-sm text-slate-900 dark:text-[#F5F5F5]"
                  />
                </div>
                <div>
                  <label htmlFor="intl-prefix" className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                    بادئة الرقم الدولي
                  </label>
                  <input
                    id="intl-prefix"
                    type="text"
                    maxLength={4}
                    value={settings.calling.internationalPrefix}
                    onChange={(e) =>
                      onUpdateSettings({ calling: { ...settings.calling, internationalPrefix: e.target.value } })
                    }
                    className="mt-1.5 w-full glass-input rounded-xl px-3 py-2 font-mono text-sm text-slate-900 dark:text-[#F5F5F5]"
                  />
                </div>
              </div>

              <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-800 dark:bg-zinc-950">
                <label htmlFor="phone-tester" className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                  جرّب تحويل أي رقم جوال مباشرة
                </label>
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <input
                    id="phone-tester"
                    type="text"
                    dir="ltr"
                    value={testPhoneInput}
                    onChange={(e) => setTestPhoneInput(e.target.value)}
                    className="w-60 rounded-lg border border-zinc-200 bg-white px-3 py-2 font-mono text-sm dark:border-zinc-700 dark:bg-zinc-900"
                  />
                  <div className="text-xs">
                    <span className="text-zinc-500">رقم الاتصال: </span>
                    <strong className="font-mono text-sm text-[var(--brand-primary)]" dir="ltr">
                      {livePhoneResult.dialString || '—'}
                    </strong>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* 6. SYNC */}
          {tab === 'sync' && (
            <div className="max-w-2xl space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="font-display text-base font-bold text-zinc-950 dark:text-zinc-50">
                  إعدادات تحديث الحجوزات التلقائي
                </h3>
                <button
                  type="button"
                  onClick={onOpenSyncLogs}
                  className="text-xs font-semibold text-[var(--brand-primary)] hover:underline"
                >
                  عرض سجل المزامنة ←
                </button>
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="sync-interval" className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                    تكرار التحديث التلقائي (ثانية)
                  </label>
                  <input
                    id="sync-interval"
                    type="number"
                    min={15}
                    max={3600}
                    value={settings.sync.intervalSeconds}
                    onChange={(e) =>
                      onUpdateSettings({
                        sync: { ...settings.sync, intervalSeconds: Number(e.target.value) || 60 },
                      })
                    }
                    className="mt-1.5 w-full glass-input rounded-xl px-3 py-2 font-mono text-sm text-slate-900 dark:text-[#F5F5F5]"
                  />
                </div>
                <div>
                  <label htmlFor="sync-batch" className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                    عدد السجلات في كل دفعة
                  </label>
                  <input
                    id="sync-batch"
                    type="number"
                    min={10}
                    max={500}
                    value={settings.sync.batchSize}
                    onChange={(e) =>
                      onUpdateSettings({ sync: { ...settings.sync, batchSize: Number(e.target.value) || 50 } })
                    }
                    className="mt-1.5 w-full glass-input rounded-xl px-3 py-2 font-mono text-sm text-slate-900 dark:text-[#F5F5F5]"
                  />
                </div>
                <div>
                  <label htmlFor="sync-retries" className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                    محاولات إعادة الاتصال
                  </label>
                  <input
                    id="sync-retries"
                    type="number"
                    min={1}
                    max={10}
                    value={settings.sync.maxRetries}
                    onChange={(e) =>
                      onUpdateSettings({ sync: { ...settings.sync, maxRetries: Number(e.target.value) || 3 } })
                    }
                    className="mt-1.5 w-full glass-input rounded-xl px-3 py-2 font-mono text-sm text-slate-900 dark:text-[#F5F5F5]"
                  />
                </div>
                <div>
                  <label htmlFor="sync-timeout" className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                    مهلة الانتظار (مللي ثانية)
                  </label>
                  <input
                    id="sync-timeout"
                    type="number"
                    min={1000}
                    max={60000}
                    step={500}
                    value={settings.sync.timeoutMs}
                    onChange={(e) =>
                      onUpdateSettings({ sync: { ...settings.sync, timeoutMs: Number(e.target.value) || 8000 } })
                    }
                    className="mt-1.5 w-full glass-input rounded-xl px-3 py-2 font-mono text-sm text-slate-900 dark:text-[#F5F5F5]"
                  />
                </div>
              </div>
            </div>
          )}

          {/* 7. SECURITY */}
          {tab === 'security' && (
            <div className="max-w-2xl space-y-5">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-5 w-5 text-emerald-500" />
                <h3 className="font-display text-base font-bold text-zinc-950 dark:text-zinc-50">
                  الحساب والأمان
                </h3>
              </div>
              <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                تُحفظ مفاتيح الاتصال مشفّرة بالكامل على الخادم ولا تظهر في المتصفح، كما تُدار الجلسات بطريقة آمنة تحمي بيانات الحجوزات.
              </p>

              {hasAdminPassword ? (
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-xs text-emerald-700 dark:text-emerald-400">
                  قفل الجلسة بكلمة مرور المشغل مفعّل ونشط. يمكنك قفل الشاشة في أي وقت من قائمة الحساب أعلى الشاشة.
                </div>
              ) : (
                <form onSubmit={handleClaimPassword} className="space-y-3 rounded-xl border border-zinc-200 p-4 dark:border-zinc-800">
                  <label htmlFor="claim-pass" className="block text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                    تعيين كلمة مرور لحماية مركز العمليات
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <input
                      id="claim-pass"
                      type="password"
                      value={newPasscode}
                      onChange={(e) => setNewPasscode(e.target.value)}
                      placeholder="6 أحرف فأكثر..."
                      className="min-w-[220px] flex-1 glass-input rounded-xl px-3 py-2 text-sm text-slate-900 dark:text-[#F5F5F5]"
                    />
                    <button
                      type="submit"
                      disabled={savingAuth}
                      className="rounded-lg bg-[var(--brand-primary)] px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-60"
                    >
                      تفعيل الحماية
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {/* 8. HEALTH LINK */}
          {tab === 'health' && (
            <div className="max-w-2xl space-y-4">
              <h3 className="font-display text-base font-bold text-zinc-950 dark:text-zinc-50">
                صحة النظام والنسخ الاحتياطي
              </h3>
              <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                راجع حالة اتصال مصدر الحجوزات، وقاعدة البيانات، ومحرك التحديث، وسجل الحوادث، بالإضافة إلى تنزيل نسخة احتياطية كاملة في أي وقت.
              </p>
              <button
                type="button"
                onClick={onOpenHealth}
                className="inline-flex items-center gap-2 rounded-lg bg-[var(--brand-primary)] px-4 py-2.5 text-xs font-semibold text-white hover:opacity-90"
              >
                <HeartPulse className="h-4 w-4" />
                <span>فتح شاشة صحة النظام الكاملة</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
