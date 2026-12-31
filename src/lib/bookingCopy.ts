import type { Booking, SystemSettings } from '../types.ts';
import {
  BOOKING_STATUS_LABELS,
  EXECUTION_STATUS_LABELS,
  getEffectiveReturnDateIso,
  isBookingAwaitingPickup,
  isBookingEligibleForReturn,
  isCreatedBooking,
  isDropoffOverdue,
  isPickedUpRawStatus,
  isPickupOverdue,
} from './bookingRules.ts';
import { formatCallNumber } from './phone.ts';
import { formatArabicDuration, formatDualZonedTimes, formatZonedDateTime } from './time.ts';

export type BookingCopyScope =
  | 'full'
  | 'customer'
  | 'vehicle'
  | 'schedule'
  | 'financial'
  | 'extensions'
  | 'bookingNumber'
  | 'supportSummary';

export function getOperationalStatusLabel(booking: Booking, now: Date = new Date()): {
  label: string;
  tone: 'urgent' | 'warning' | 'info' | 'success' | 'neutral';
} {
  if (booking.bookingStatus === 'cancelled') {
    return { label: 'ملغي', tone: 'neutral' };
  }
  if (booking.bookingStatus === 'rejected') {
    return { label: 'مرفوض', tone: 'neutral' };
  }
  if (booking.bookingStatus === 'completed') {
    return { label: 'مكتمل', tone: 'success' };
  }
  if (isCreatedBooking(booking)) {
    return { label: 'حجز جديد (تم الإنشاء)', tone: 'info' };
  }
  if (isPickupOverdue(booking, now)) {
    return { label: 'استلام متأخر', tone: 'urgent' };
  }
  if (isDropoffOverdue(booking, now)) {
    return { label: 'تسليم متأخر', tone: 'urgent' };
  }
  const nowMs = now.getTime();
  const effectiveReturnIso = getEffectiveReturnDateIso(booking);
  const pickupDelta = new Date(booking.pickupAt).getTime() - nowMs;
  const dropoffDelta = new Date(effectiveReturnIso).getTime() - nowMs;
  if (isBookingAwaitingPickup(booking) && pickupDelta >= 0 && pickupDelta <= 3600_000) {
    return { label: 'استلام قريب', tone: 'warning' };
  }
  if (isBookingEligibleForReturn(booking) && dropoffDelta >= 0 && dropoffDelta <= 3600_000) {
    return { label: 'تسليم قريب', tone: 'warning' };
  }
  if (isPickedUpRawStatus(booking.officialStatus ?? booking.rawStatus)) {
    return { label: 'تم الاستلام (PICKED_UP)', tone: 'success' };
  }
  if (isBookingAwaitingPickup(booking)) {
    return { label: 'بانتظار الاستلام', tone: 'info' };
  }
  if (booking.extensionStatus !== 'none' || (booking.extensions?.length ?? 0) > 0) {
    return { label: 'تم التمديد', tone: 'info' };
  }
  if (booking.bookingStatus === 'pending') {
    return { label: 'يحتاج متابعة', tone: 'warning' };
  }
  return { label: 'تحت المتابعة', tone: 'neutral' };
}

export function getExtensionSummary(booking: Booking): {
  count: number;
  confirmedCount: number;
  pendingCount: number;
  totalHours: number;
  totalLabel: string;
  originalDropoffAt: string;
  currentDropoffAt: string;
  latestExtensionAt: string | null;
} {
  const list = booking.extensions ?? [];
  const confirmedList = list.filter((item) => item.status === 'confirmed' || item.status === 'local_recorded');
  const pendingList = list.filter((item) => item.status === 'pending');
  const effectiveDropoffAt = getEffectiveReturnDateIso(booking);
  const count = list.length > 0 ? list.length : booking.extensionStatus !== 'none' ? 1 : 0;
  let totalHours = confirmedList.reduce((sum, item) => sum + (item.durationHours || 0), 0);
  if (totalHours === 0 && booking.originalDropoffAt) {
    const diff = new Date(effectiveDropoffAt).getTime() - new Date(booking.originalDropoffAt).getTime();
    if (diff > 0) totalHours = Math.round(diff / 3600_000);
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  const totalLabel =
    totalHours === 0
      ? 'لا يوجد'
      : [days > 0 ? `${days} يوم` : '', remHours > 0 ? `${remHours} ساعة` : ''].filter(Boolean).join(' و ');

  const latest =
    confirmedList.length > 0
      ? [...confirmedList].sort((a, b) => b.extendedAt.localeCompare(a.extendedAt))[0].extendedAt
      : list.length > 0
        ? [...list].sort((a, b) => b.extendedAt.localeCompare(a.extendedAt))[0].extendedAt
        : null;

  return {
    count,
    confirmedCount: confirmedList.length || (booking.extensionStatus !== 'none' && list.length === 0 ? 1 : 0),
    pendingCount: pendingList.length,
    totalHours,
    totalLabel,
    originalDropoffAt: booking.originalDropoffAt ?? booking.dropoffAt,
    currentDropoffAt: effectiveDropoffAt,
    latestExtensionAt: latest,
  };
}

/**
 * Reliable clipboard copy helper with textarea fallback for iframe / restricted browser contexts.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }
  if (typeof document !== 'undefined') {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    try {
      const ok = document.execCommand('copy');
      document.body.removeChild(textarea);
      return ok;
    } catch {
      document.body.removeChild(textarea);
      return false;
    }
  }
  return false;
}

function fmtMoney(amount: number | undefined, currency?: string): string {
  if (amount === undefined || Number.isNaN(amount)) return 'غير متوفر';
  const cur = currency ? ` ${currency}` : '';
  return `${amount.toLocaleString('en-US')}${cur}`;
}

export function formatBookingCopyText(
  booking: Booking,
  scope: BookingCopyScope,
  settings?: SystemSettings,
  now: Date = new Date(),
): string {
  const tzDisplay = settings?.schedule.timezoneDisplay ?? 'both';
  const clockFormat = settings?.schedule.clockFormat ?? '24h';
  const primaryTz = settings?.schedule.primaryTimezone ?? 'Asia/Riyadh';
  const opStatus = getOperationalStatusLabel(booking, now);
  const rawStatus = booking.rawStatus ?? booking.bookingStatus;
  const ext = getExtensionSummary(booking);
  const currency = booking.payment?.currency;
  const callInfo = formatCallNumber(booking.customerPhone, settings?.calling);

  if (scope === 'bookingNumber') {
    return booking.bookingNumber;
  }

  if (scope === 'customer') {
    const lines = [
      'بيانات العميل — TOP GUN',
      `- الاسم: ${booking.customerName}`,
      `- رقم الجوال: ${booking.customerPhone}`,
    ];
    if (callInfo.dialString) lines.push(`- رقم الاتصال المباشر: ${callInfo.dialString}`);
    if (booking.customerNationalId) lines.push(`- رقم الهوية: ${booking.customerNationalId}`);
    if (booking.customerEmail) lines.push(`- البريد الإلكتروني: ${booking.customerEmail}`);
    return lines.join('\n');
  }

  if (scope === 'vehicle') {
    const v = booking.vehicle;
    return [
      'بيانات السيارة — TOP GUN',
      `- نوع السيارة: ${[v?.make, v?.model].filter(Boolean).join(' ') || 'غير متوفر'}`,
      `- الموديل: ${v?.year ?? 'غير متوفر'}`,
      `- اللوحة: ${v?.plateNumber ?? 'غير متوفر'}`,
      `- الفئة: ${v?.category ?? 'غير متوفر'}`,
      `- الفرع: ${v?.branch ?? 'غير متوفر'}`,
      ...(v?.companyName ? [`- شركة التأجير: ${v.companyName}`] : []),
    ].join('\n');
  }

  if (scope === 'schedule') {
    const pickupTimes = formatDualZonedTimes(booking.pickupAt, tzDisplay, clockFormat)
      .map((t) => `${t.label}: ${t.formatted}`)
      .join(' | ');
    const dropoffTimes = formatDualZonedTimes(booking.dropoffAt, tzDisplay, clockFormat)
      .map((t) => `${t.label}: ${t.formatted}`)
      .join(' | ');
    return [
      `مواعيد الحجز #${booking.bookingNumber} — TOP GUN`,
      `- الاستلام: ${pickupTimes}`,
      ...(booking.pickupLocation ? [`- موقع الاستلام: ${booking.pickupLocation}`] : []),
      `- التسليم الأصلي: ${formatZonedDateTime(ext.originalDropoffAt, primaryTz, false, clockFormat)}`,
      `- التسليم الحالي: ${dropoffTimes}`,
      ...(booking.returnLocation ? [`- موقع التسليم: ${booking.returnLocation}`] : []),
    ].join('\n');
  }

  if (scope === 'financial') {
    const p = booking.payment;
    const d = booking.discounts;
    return [
      `التفاصيل المالية #${booking.bookingNumber} — TOP GUN`,
      `- القيمة الأساسية: ${fmtMoney(p?.baseAmount, currency)}`,
      `- رسوم التمديد: ${fmtMoney(p?.extensionFee, currency)}`,
      ...(p?.adminFee !== undefined ? [`- الرسوم الإدارية: ${fmtMoney(p.adminFee, currency)}`] : []),
      ...(p?.otherCharges !== undefined ? [`- رسوم أخرى: ${fmtMoney(p.otherCharges, currency)}`] : []),
      `- الخصومات: ${fmtMoney(d?.discountAmount ?? p?.discountAmount, currency)}`,
      ...(d?.couponCode ? [`- كود الخصم: ${d.couponCode}`] : []),
      ...(d?.pointsUsed !== undefined ? [`- النقاط المستخدمة: ${d.pointsUsed}`] : []),
      `- الضرائب والرسوم: ${fmtMoney(p?.taxAmount, currency)}`,
      `- الإجمالي: ${fmtMoney(p?.totalAmount, currency)}`,
      `- المدفوع: ${fmtMoney(p?.paidAmount, currency)}`,
      `- المتبقي: ${fmtMoney(p?.remainingAmount, currency)}`,
      `- حالة الدفع: ${p?.paymentStatusRaw ?? p?.paymentStatus ?? 'غير متوفر'}`,
      `- طريقة الدفع: ${p?.paymentMethod ?? 'غير متوفر'}`,
    ].join('\n');
  }

  if (scope === 'extensions') {
    return [
      `سجل التمديدات #${booking.bookingNumber} — TOP GUN`,
      `- عدد مرات التمديد: ${ext.count}`,
      `- إجمالي مدة التمديد: ${ext.totalLabel}`,
      `- تاريخ التسليم الأصلي: ${formatZonedDateTime(ext.originalDropoffAt, primaryTz, false, clockFormat)}`,
      `- تاريخ التسليم الحالي: ${formatZonedDateTime(ext.currentDropoffAt, primaryTz, false, clockFormat)}`,
      `- آخر تمديد: ${ext.latestExtensionAt ? formatZonedDateTime(ext.latestExtensionAt, primaryTz, false, clockFormat) : 'غير متوفر'}`,
    ].join('\n');
  }

  if (scope === 'supportSummary') {
    const overdueMsg = isPickupOverdue(booking, now)
      ? `تنبيه: استلام متأخر منذ ${formatArabicDuration(now.getTime() - new Date(booking.pickupAt).getTime())}`
      : isDropoffOverdue(booking, now)
        ? `تنبيه: تسليم متأخر منذ ${formatArabicDuration(now.getTime() - new Date(booking.dropoffAt).getTime())}`
        : `الحالة التشغيلية: ${opStatus.label}`;
    return [
      `ملخص خدمة العملاء — #${booking.bookingNumber}`,
      `العميل: ${booking.customerName} (${booking.customerPhone})`,
      `الاستلام: ${formatZonedDateTime(booking.pickupAt, primaryTz, false, clockFormat)}`,
      `التسليم: ${formatZonedDateTime(booking.dropoffAt, primaryTz, false, clockFormat)}`,
      overdueMsg,
    ].join('\n');
  }

  // FULL exact §7 format
  const p = booking.payment;
  const d = booking.discounts;
  const v = booking.vehicle;

  return [
    'ملخص الحجز — TOP GUN',
    '',
    `رقم الحجز: ${booking.bookingNumber} | الحالة الأصلية: ${booking.rawStatus ?? booking.officialStatus ?? 'غير متوفر'}`,
    '',
    'بيانات العميل',
    `- الاسم: ${booking.customerName}`,
    `- رقم الجوال: ${booking.customerPhone}`,
    `- رقم الهوية: ${booking.customerNationalId ?? 'غير متوفر'}`,
    '',
    'بيانات السيارة',
    `- الشركة: ${v?.companyName ?? 'غير متوفر'}`,
    `- نوع السيارة: ${[v?.make, v?.model].filter(Boolean).join(' ') || 'غير متوفر'}`,
    `- الموديل: ${v?.year ?? 'غير متوفر'}`,
    `- اللوحة: ${v?.plateNumber ?? 'غير متوفر'}`,
    '',
    'مواعيد الحجز',
    `- الاستلام: ${formatZonedDateTime(booking.pickupAt, primaryTz, false, clockFormat)}`,
    `- التسليم الأصلي: ${formatZonedDateTime(ext.originalDropoffAt, primaryTz, false, clockFormat)}`,
    `- التسليم الحالي: ${formatZonedDateTime(ext.currentDropoffAt, primaryTz, false, clockFormat)}`,
    `- المنطقة الزمنية: ${primaryTz} / Africa/Cairo`,
    '',
    'التمديدات',
    `- عدد مرات التمديد: ${ext.count}`,
    `- إجمالي مدة التمديد: ${ext.totalLabel}`,
    `- آخر تمديد: ${ext.latestExtensionAt ? formatZonedDateTime(ext.latestExtensionAt, primaryTz, false, clockFormat) : 'غير متوفر'}`,
    '',
    'التفاصيل المالية',
    `- قيمة الحجز الأساسية: ${fmtMoney(p?.baseAmount, currency)}`,
    `- قيمة التمديدات: ${fmtMoney(p?.extensionFee, currency)}`,
    `- الخصومات: ${fmtMoney(d?.discountAmount ?? p?.discountAmount, currency)}`,
    `- الضرائب: ${fmtMoney(p?.taxAmount, currency)}`,
    `- النقاط المستخدمة: ${d?.pointsUsed !== undefined ? String(d.pointsUsed) : 'غير متوفر'}`,
    `- الإجمالي: ${fmtMoney(p?.totalAmount, currency)}`,
    `- المدفوع: ${fmtMoney(p?.paidAmount, currency)}`,
    `- المتبقي: ${fmtMoney(p?.remainingAmount, currency)}`,
    `- حالة الدفع: ${p?.paymentStatusRaw ?? p?.paymentStatus ?? 'غير متوفر'}`,
    `- طريقة الدفع: ${p?.paymentMethod ?? 'غير متوفر'}`,
    '',
    'حالة الحجز',
    `- الحالة الأصلية: ${rawStatus} (${BOOKING_STATUS_LABELS[booking.bookingStatus]})`,
    `- الحالة التشغيلية: ${opStatus.label}`,
    `- تنفيذ الاستلام/التسليم: ${EXECUTION_STATUS_LABELS[booking.pickupExecutionStatus]} / ${EXECUTION_STATUS_LABELS[booking.dropoffExecutionStatus]}`,
    `- آخر تحديث: ${formatZonedDateTime(booking.sourceUpdatedAt, primaryTz, false, clockFormat)}`,
  ].join('\n');
}
