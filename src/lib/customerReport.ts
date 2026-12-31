import type { Booking, BookingEvent, Customer } from '../types.ts';
import { BOOKING_STATUS_LABELS } from './bookingRules.ts';
import { formatZonedDateTime } from './time.ts';

export interface CustomerReportStats {
  totalBookings: number;
  active: number;
  completed: number;
  cancelled: number;
  rejected: number;
  overdue: number;
  totalAmount: number | null;
  currency: string | null;
  companies: string[];
  firstBookingAt: string | null;
  lastBookingAt: string | null;
}

export interface CustomerReportInput {
  customer: Customer;
  stats: CustomerReportStats;
  bookings: Booking[];
  events: BookingEvent[];
  primaryTimezone: string;
  clockFormat?: '12h' | '24h';
  generatedAt?: Date;
}

export function getBookingVehicleLabel(b: Booking): string {
  const parts = [b.vehicle?.make, b.vehicle?.model, b.vehicle?.year].filter(Boolean);
  return parts.length > 0 ? parts.join(' ') : 'غير متوفر';
}

export function getBookingCompanyLabel(b: Booking): string {
  return b.vehicle?.companyName?.trim() || b.vehicle?.branch?.trim() || 'غير متوفر';
}

function escapeCsvCell(value: string | number | null | undefined): string {
  const str = value == null ? '' : String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function escapeHtml(value: string | number | null | undefined): string {
  if (value == null) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function sanitizeFileSlug(name: string): string {
  return (
    name
      .trim()
      .replace(/[^\p{L}\p{N}_-]+/gu, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'customer'
  );
}

export function buildCustomerBookingsCsv(input: CustomerReportInput): string {
  const tz = input.primaryTimezone;
  const cf = input.clockFormat ?? '12h';
  const headers = [
    'Customer ID',
    'Customer Name',
    'Phone',
    'Email',
    'National ID',
    'Booking Number',
    'Vehicle',
    'Rental Company',
    'Branch',
    'Pickup At',
    'Dropoff At',
    'Booking Status',
    'API Status',
    'Payment Status',
    'Total Amount',
    'Currency',
    'Extensions',
    'Created At',
  ];

  const rows = input.bookings.map((b) => [
    input.customer.id,
    input.customer.fullName,
    input.customer.phoneRaw || input.customer.phoneNormalized,
    input.customer.email ?? '',
    input.customer.nationalId ?? '',
    b.bookingNumber,
    getBookingVehicleLabel(b) === 'غير متوفر' ? '' : getBookingVehicleLabel(b),
    b.vehicle?.companyName ?? '',
    b.vehicle?.branch ?? '',
    formatZonedDateTime(b.pickupAt, tz, false, cf),
    formatZonedDateTime(b.dropoffAt, tz, false, cf),
    BOOKING_STATUS_LABELS[b.bookingStatus] ?? b.bookingStatus,
    b.rawStatus ?? b.bookingStatus,
    b.payment?.paymentStatus ?? '',
    b.payment?.totalAmount ?? '',
    b.payment?.currency ?? '',
    b.extensions?.length ?? 0,
    formatZonedDateTime(b.createdAt, tz, false, cf),
  ]);

  return [headers, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
}

export function downloadCustomerCsv(input: CustomerReportInput): void {
  const csv = `\uFEFF${buildCustomerBookingsCsv(input)}`;
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const slug = sanitizeFileSlug(input.customer.fullName);
  const stamp = (input.generatedAt ?? new Date()).toISOString().slice(0, 10);
  triggerBlobDownload(blob, `TOPGUN_Customer_${slug}_${stamp}.csv`);
}

export function buildCustomerExcelXml(input: CustomerReportInput): string {
  const tz = input.primaryTimezone;
  const cf = input.clockFormat ?? '12h';
  const generatedStr = formatZonedDateTime((input.generatedAt ?? new Date()).toISOString(), tz, false, cf);

  const cell = (val: string | number | null | undefined, style?: string, type: 'String' | 'Number' = 'String') =>
    `<Cell${style ? ` ss:StyleID="${style}"` : ''}><Data ss:Type="${type}">${escapeHtml(val ?? '')}</Data></Cell>`;

  const summaryRows = [
    ['Customer ID', input.customer.id],
    ['Full Name', input.customer.fullName],
    ['Phone', input.customer.phoneRaw || input.customer.phoneNormalized],
    ['Email', input.customer.email ?? 'غير متوفر'],
    ['National ID', input.customer.nationalId ?? 'غير متوفر'],
    ['Notes', input.customer.notes ?? 'غير متوفر'],
    ['Total Bookings', input.stats.totalBookings],
    ['Active Bookings', input.stats.active],
    ['Completed Bookings', input.stats.completed],
    ['Cancelled Bookings', input.stats.cancelled],
    ['Rejected Bookings', input.stats.rejected],
    ['Overdue Bookings', input.stats.overdue],
    ['Total Billed', input.stats.totalAmount != null ? `${input.stats.totalAmount} ${input.stats.currency ?? ''}`.trim() : 'غير متوفر'],
    ['Rental Companies', input.stats.companies.length > 0 ? input.stats.companies.join(' | ') : 'غير متوفر'],
    ['Report Generated', generatedStr],
  ]
    .map(([k, v]) => `<Row>${cell(k, 'Header')}${cell(v)}</Row>`)
    .join('');

  const bookingHeaders = [
    'Booking Number',
    'Vehicle',
    'Rental Company',
    'Pickup At',
    'Dropoff At',
    'Status',
    'API Status',
    'Payment',
    'Amount',
    'Currency',
    'Extensions',
    'Created At',
  ];

  const bookingRows = input.bookings
    .map((b) => {
      const amountVal = typeof b.payment?.totalAmount === 'number' ? b.payment.totalAmount : null;
      return `<Row>${[
        cell(b.bookingNumber),
        cell(getBookingVehicleLabel(b)),
        cell(getBookingCompanyLabel(b)),
        cell(formatZonedDateTime(b.pickupAt, tz, false, cf)),
        cell(formatZonedDateTime(b.dropoffAt, tz, false, cf)),
        cell(BOOKING_STATUS_LABELS[b.bookingStatus] ?? b.bookingStatus),
        cell(b.rawStatus ?? b.bookingStatus),
        cell(b.payment?.paymentStatus ?? 'غير متوفر'),
        amountVal != null ? cell(amountVal, undefined, 'Number') : cell(''),
        cell(b.payment?.currency ?? ''),
        cell(b.extensions?.length ?? 0, undefined, 'Number'),
        cell(formatZonedDateTime(b.createdAt, tz, false, cf)),
      ].join('')}</Row>`;
    })
    .join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="Header">
   <Font ss:Bold="1" ss:Color="#FFFFFF"/>
   <Interior ss:Color="#DF2531" ss:Pattern="Solid"/>
  </Style>
 </Styles>
 <Worksheet ss:Name="Customer Summary">
  <Table>
   <Column ss:Width="180"/><Column ss:Width="260"/>
   ${summaryRows}
  </Table>
 </Worksheet>
 <Worksheet ss:Name="Booking History">
  <Table>
   <Row>${bookingHeaders.map((h) => cell(h, 'Header')).join('')}</Row>
   ${bookingRows}
  </Table>
 </Worksheet>
</Workbook>`;
}

export function downloadCustomerExcel(input: CustomerReportInput): void {
  const xml = buildCustomerExcelXml(input);
  const blob = new Blob([xml], { type: 'application/vnd.ms-excel;charset=utf-8;' });
  const slug = sanitizeFileSlug(input.customer.fullName);
  const stamp = (input.generatedAt ?? new Date()).toISOString().slice(0, 10);
  triggerBlobDownload(blob, `TOPGUN_Customer_${slug}_${stamp}.xls`);
}

export function buildCustomerReportHtml(input: CustomerReportInput): string {
  const tz = input.primaryTimezone;
  const cf = input.clockFormat ?? '12h';
  const gen = input.generatedAt ?? new Date();
  const genStr = formatZonedDateTime(gen.toISOString(), tz, false, cf);

  const bookingsHtml =
    input.bookings.length === 0
      ? `<tr><td colspan="7" style="text-align:center;color:#64748b;padding:18px;">لا توجد حجوزات مسجلة لهذا العميل.</td></tr>`
      : input.bookings
          .map(
            (b) => `<tr>
              <td dir="ltr" class="mono"><strong>#${escapeHtml(b.bookingNumber)}</strong></td>
              <td>${escapeHtml(getBookingVehicleLabel(b))}</td>
              <td>${escapeHtml(getBookingCompanyLabel(b))}</td>
              <td dir="ltr" class="mono">${escapeHtml(formatZonedDateTime(b.pickupAt, tz, false, cf))}</td>
              <td dir="ltr" class="mono">${escapeHtml(formatZonedDateTime(b.dropoffAt, tz, false, cf))}</td>
              <td>${escapeHtml(BOOKING_STATUS_LABELS[b.bookingStatus] ?? b.bookingStatus)} <span class="muted">(${escapeHtml(b.rawStatus ?? b.bookingStatus)})</span></td>
              <td dir="ltr" class="mono">${b.payment?.totalAmount != null ? `${escapeHtml(b.payment.totalAmount)} ${escapeHtml(b.payment.currency ?? '')}` : '—'}</td>
            </tr>`,
          )
          .join('');

  const timelineHtml =
    input.events.length === 0
      ? `<p class="muted">لا توجد أحداث مسجلة في سجل العمليات بعد.</p>`
      : `<ul class="timeline">${input.events
          .slice(0, 25)
          .map(
            (ev) => `<li>
              <span class="ev-title">${escapeHtml(ev.summary)}</span>
              <span dir="ltr" class="mono muted">${escapeHtml(formatZonedDateTime(ev.createdAt, tz, false, cf))}</span>
            </li>`,
          )
          .join('')}</ul>`;

  const notesHtml = input.customer.notes
    ? `<div class="notes-box"><strong>ملاحظات العميل:</strong> ${escapeHtml(input.customer.notes)}</div>`
    : '';

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="UTF-8" />
<title>TOP GUN — تقرير العميل: ${escapeHtml(input.customer.fullName)}</title>
<style>
  @page { size: A4; margin: 16mm 14mm; }
  * { box-sizing: border-box; }
  body {
    font-family: "IBM Plex Sans Arabic", "Cairo", system-ui, -apple-system, sans-serif;
    color: #0f172a;
    margin: 0;
    padding: 0;
    font-size: 11px;
    line-height: 1.5;
  }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .muted { color: #64748b; font-size: 10px; }
  .header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    border-bottom: 2px solid #df2531;
    padding-bottom: 12px;
    margin-bottom: 16px;
  }
  .brand { font-size: 20px; font-weight: 800; color: #df2531; letter-spacing: 0.04em; }
  .subtitle { color: #475569; font-size: 11px; }
  h1 { font-size: 17px; margin: 0 0 4px; }
  h2 { font-size: 13px; margin: 18px 0 8px; padding-bottom: 4px; border-bottom: 1px solid #e2e8f0; color: #0f172a; }
  .info-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
    margin-bottom: 14px;
  }
  .info-card {
    border: 1px solid #e2e8f0;
    border-radius: 8px;
    padding: 8px 10px;
    background: #f8fafc;
  }
  .info-label { font-size: 9.5px; color: #64748b; }
  .info-value { font-size: 11.5px; font-weight: 700; margin-top: 2px; word-break: break-word; }
  .stats-grid {
    display: grid;
    grid-template-columns: repeat(6, 1fr);
    gap: 8px;
    margin-bottom: 14px;
  }
  .stat {
    border: 1px solid #e2e8f0;
    border-radius: 8px;
    padding: 8px;
    text-align: center;
  }
  .stat-val { font-size: 16px; font-weight: 800; }
  .stat-lbl { font-size: 9px; color: #64748b; }
  .notes-box {
    border: 1px solid #e2e8f0;
    background: #fff8f8;
    border-radius: 8px;
    padding: 8px 12px;
    margin-bottom: 12px;
    font-size: 10.5px;
  }
  table { width: 100%; border-collapse: collapse; font-size: 10px; }
  th {
    background: #0f172a;
    color: #fff;
    padding: 7px 6px;
    text-align: right;
    font-weight: 700;
  }
  td {
    border-bottom: 1px solid #e2e8f0;
    padding: 6px;
    vertical-align: top;
  }
  tr:nth-child(even) td { background: #f8fafc; }
  .timeline { list-style: none; padding: 0; margin: 0; }
  .timeline li {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    padding: 6px 0;
    border-bottom: 1px dashed #e2e8f0;
  }
  .ev-title { font-weight: 600; }
  .footer {
    margin-top: 22px;
    padding-top: 8px;
    border-top: 1px solid #cbd5e1;
    display: flex;
    justify-content: space-between;
    font-size: 9.5px;
    color: #64748b;
  }
</style>
</head>
<body>
  <div class="header">
    <div>
      <div class="brand">TOP GUN</div>
      <div class="subtitle">منصة إدارة الحجوزات والعمليات الذكية · تقرير ذكاء العميل</div>
    </div>
    <div style="text-align:left;">
      <div class="muted">Report Generated</div>
      <div dir="ltr" class="mono"><strong>${escapeHtml(genStr)}</strong></div>
      <div class="muted" dir="ltr">${escapeHtml(tz)}</div>
    </div>
  </div>

  <h1>${escapeHtml(input.customer.fullName)}</h1>
  <div class="muted" dir="ltr" style="margin-bottom:12px;">Customer ID: ${escapeHtml(input.customer.id)}</div>

  <div class="info-grid">
    <div class="info-card">
      <div class="info-label">رقم الجوال</div>
      <div class="info-value mono" dir="ltr">${escapeHtml(input.customer.phoneRaw || input.customer.phoneNormalized || 'غير متوفر')}</div>
    </div>
    <div class="info-card">
      <div class="info-label">البريد الإلكتروني</div>
      <div class="info-value mono" dir="ltr">${escapeHtml(input.customer.email ?? 'غير متوفر')}</div>
    </div>
    <div class="info-card">
      <div class="info-label">رقم الهوية</div>
      <div class="info-value mono" dir="ltr">${escapeHtml(input.customer.nationalId ?? 'غير متوفر')}</div>
    </div>
    <div class="info-card">
      <div class="info-label">أول حجز / التسجيل</div>
      <div class="info-value mono" dir="ltr">${escapeHtml(input.stats.firstBookingAt ? formatZonedDateTime(input.stats.firstBookingAt, tz, false, cf) : 'غير متوفر')}</div>
    </div>
    <div class="info-card">
      <div class="info-label">آخر نشاط</div>
      <div class="info-value mono" dir="ltr">${escapeHtml(input.stats.lastBookingAt ? formatZonedDateTime(input.stats.lastBookingAt, tz, false, cf) : 'غير متوفر')}</div>
    </div>
    <div class="info-card">
      <div class="info-label">شركات التأجير المرتبطة</div>
      <div class="info-value">${escapeHtml(input.stats.companies.length > 0 ? input.stats.companies.join('، ') : 'غير متوفر')}</div>
    </div>
  </div>

  <div class="stats-grid">
    <div class="stat"><div class="stat-val mono">${input.stats.totalBookings}</div><div class="stat-lbl">إجمالي الحجوزات</div></div>
    <div class="stat"><div class="stat-val mono" style="color:#0d9488;">${input.stats.active}</div><div class="stat-lbl">نشطة</div></div>
    <div class="stat"><div class="stat-val mono" style="color:#059669;">${input.stats.completed}</div><div class="stat-lbl">مكتملة</div></div>
    <div class="stat"><div class="stat-val mono" style="color:#df2531;">${input.stats.overdue}</div><div class="stat-lbl">متأخرة</div></div>
    <div class="stat"><div class="stat-val mono" style="color:#b45309;">${input.stats.cancelled}</div><div class="stat-lbl">ملغاة</div></div>
    <div class="stat"><div class="stat-val mono" style="color:#64748b;">${input.stats.rejected}</div><div class="stat-lbl">مرفوضة</div></div>
  </div>

  ${notesHtml}

  <h2>سجل الحجوزات (${input.bookings.length})</h2>
  <table>
    <thead>
      <tr>
        <th>رقم الحجز</th>
        <th>المركبة</th>
        <th>شركة التأجير</th>
        <th>الاستلام</th>
        <th>التسليم</th>
        <th>الحالة</th>
        <th>القيمة</th>
      </tr>
    </thead>
    <tbody>${bookingsHtml}</tbody>
  </table>

  <h2>الخط الزمني للعمليات الفعلية</h2>
  ${timelineHtml}

  <div class="footer">
    <span>TOP GUN Operations Platform — Confidential Customer Record</span>
    <span dir="ltr" class="mono">ID: ${escapeHtml(input.customer.id)} · ${escapeHtml(genStr)}</span>
  </div>
</body>
</html>`;
}

/**
 * Print-to-PDF using a hidden same-origin iframe (iframe-safe, zero window.open).
 * Preserves vector Arabic RTL + English LTR typography cleanly in browsers.
 */
export function printCustomerPdfReport(input: CustomerReportInput): boolean {
  if (typeof document === 'undefined') return false;
  const html = buildCustomerReportHtml(input);
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.setAttribute('aria-hidden', 'true');
  document.body.appendChild(iframe);

  const win = iframe.contentWindow;
  if (!win) {
    document.body.removeChild(iframe);
    return false;
  }

  win.document.open();
  win.document.write(html);
  win.document.close();

  const cleanup = () => {
    setTimeout(() => {
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
    }, 1000);
  };

  setTimeout(() => {
    try {
      win.focus();
      win.print();
    } finally {
      cleanup();
    }
  }, 220);

  return true;
}
