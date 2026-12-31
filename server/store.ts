import crypto from 'node:crypto';
import type {
  AuditLogEntry,
  Booking,
  BookingEvent,
  Customer,
  CustomerMergeRecord,
  HealthCheckItem,
  IncidentRecord,
  IntegrationCredentialState,
  ReconciliationRecord,
  SavedFilter,
  SavedView,
  SyncJob,
  SystemNotification,
  SystemSettings,
} from '../src/types.ts';
import { computeBookingFingerprint } from '../src/lib/bookingRules.ts';
import { reconcileBookingNotifications } from '../src/lib/notifications.ts';
import { DEFAULT_CALLING_SETTINGS, normalizePhoneForDedup } from '../src/lib/phone.ts';
import {
  type EncryptedPayload,
  encryptSecret,
  hashPassword,
  maskToken,
} from './crypto.ts';

export interface TopGunStoreState {
  bookings: Booking[];
  bookingsGeneration: number;
  bookingEvents: BookingEvent[];
  customers: Customer[];
  customerMerges: CustomerMergeRecord[];
  syncJobs: SyncJob[];
  syncCheckpoints: Record<string, { cursor: string; updatedAt: string; recordsCount: number }>;
  reconciliations: ReconciliationRecord[];
  notifications: SystemNotification[];
  healthChecks: HealthCheckItem[];
  incidents: IncidentRecord[];
  auditLogs: AuditLogEntry[];
  savedFilters: SavedFilter[];
  savedViews: SavedView[];
  settings: SystemSettings;
  integration: IntegrationCredentialState;
  encryptedCredential: EncryptedPayload | null;
  activeSyncLock: { jobId: string; lockedAt: string } | null;
  auth: {
    claimedAdminHash: string | null;
    sessions: Map<string, { user: string; role: 'admin' | 'operator'; createdAt: string }>;
    lockEnforced: boolean;
  };
}

function isoOffset(minutesFromNow: number): string {
  return new Date(Date.now() + minutesFromNow * 60 * 1000).toISOString();
}

export function createDefaultSettings(): SystemSettings {
  return {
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
      weekStartDay: 0, // Sunday default
      primaryTimezone: 'Asia/Riyadh',
      secondaryTimezone: 'Africa/Cairo',
      timezoneDisplay: 'both',
      clockFormat: '24h',
      localAutoExtensionEnabled: false, // Explicitly OFF by default per spec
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
}

function seedStore(): TopGunStoreState {
  const nowIso = new Date().toISOString();

  const customers: Customer[] = [
    {
      id: 'cust-01',
      fullName: 'عبدالله بن فهد العتيبي',
      phoneRaw: '+966501234567',
      phoneNormalized: normalizePhoneForDedup('+966501234567'),
      nationalId: '1084521903',
      email: 'a.alotaibi@example.sa',
      createdAt: isoOffset(-60 * 24 * 40),
      updatedAt: isoOffset(-60),
    },
    {
      id: 'cust-02',
      fullName: 'سارة محمد القحطاني',
      phoneRaw: '0559876543',
      phoneNormalized: normalizePhoneForDedup('0559876543'),
      nationalId: '1092234187',
      email: 'sara.qahtani@example.sa',
      createdAt: isoOffset(-60 * 24 * 25),
      updatedAt: isoOffset(-120),
    },
    {
      id: 'cust-03',
      fullName: 'خالد إبراهيم الدوسري',
      phoneRaw: '00966543219876',
      phoneNormalized: normalizePhoneForDedup('00966543219876'),
      nationalId: '1049981204',
      createdAt: isoOffset(-60 * 24 * 18),
      updatedAt: isoOffset(-30),
    },
    {
      id: 'cust-04',
      fullName: 'أحمد محمود الشريف',
      phoneRaw: '+201012345678',
      phoneNormalized: normalizePhoneForDedup('+201012345678'),
      nationalId: '29104152100482',
      email: 'ahmed.sherif@example.eg',
      createdAt: isoOffset(-60 * 24 * 12),
      updatedAt: isoOffset(-180),
    },
    {
      id: 'cust-05',
      fullName: 'نورة سعد الشهري',
      phoneRaw: '561122334',
      phoneNormalized: normalizePhoneForDedup('561122334'),
      nationalId: '1103349012',
      createdAt: isoOffset(-60 * 24 * 9),
      updatedAt: isoOffset(-45),
    },
    {
      id: 'cust-06',
      fullName: 'تركي ناصر الحربي',
      phoneRaw: '+966 53 441 8820',
      phoneNormalized: normalizePhoneForDedup('+966 53 441 8820'),
      nationalId: '1077213345',
      createdAt: isoOffset(-60 * 24 * 60),
      updatedAt: isoOffset(-90),
    },
    // Intentional duplicate candidate sharing normalized phone with cust-01 to demonstrate Safe Merge
    {
      id: 'cust-07',
      fullName: 'عبدالله ف. العتيبي (سجل مصدر إضافي)',
      phoneRaw: '0501234567',
      phoneNormalized: normalizePhoneForDedup('0501234567'),
      createdAt: isoOffset(-60 * 24 * 4),
      updatedAt: isoOffset(-60 * 24 * 2),
    },
    {
      id: 'cust-08',
      fullName: 'فيصل عبدالعزيز الغامدي',
      phoneRaw: '+966598877665',
      phoneNormalized: normalizePhoneForDedup('+966598877665'),
      nationalId: '1066128940',
      createdAt: isoOffset(-60 * 24 * 14),
      updatedAt: isoOffset(-20),
    },
    {
      id: 'cust-09',
      fullName: 'مها راشد الزهراني',
      phoneRaw: '+971504433221',
      phoneNormalized: normalizePhoneForDedup('+971504433221'),
      email: 'maha.z@example.ae',
      createdAt: isoOffset(-60 * 24 * 7),
      updatedAt: isoOffset(-50),
    },
  ];

  const rawBookings: Omit<Booking, 'dataFingerprint'>[] = [
    // 1. Overdue Pickup (Tier 1)
    {
      id: 'bk-01',
      bookingNumber: 'RG-88421',
      sourceId: 'src_88421',
      customerId: 'cust-01',
      customerName: 'عبدالله بن فهد العتيبي',
      customerPhone: '+966501234567',
      customerNationalId: '1084521903',
      customerEmail: 'a.alotaibi@example.sa',
      bookingStatus: 'confirmed',
      pickupExecutionStatus: 'not_started',
      dropoffExecutionStatus: 'not_started',
      extensionStatus: 'none',
      createdAt: isoOffset(-60 * 18),
      pickupAt: isoOffset(-47), // 47 minutes overdue!
      dropoffAt: isoOffset(60 * 48),
      sourceUpdatedAt: isoOffset(-15),
      pickupLocation: 'مطار الملك خالد الدولي — الصالة 5',
      returnLocation: 'مطار الملك خالد الدولي — الصالة 5',
      vehicle: {
        make: 'تويوتا',
        model: 'كامري GLE',
        year: 2025,
        plateNumber: 'أ ب ج 4821',
        category: 'سيدان تنفيذية',
        branch: 'مطار الملك خالد - الرياض',
        companyName: 'توب قن لتأجير السيارات',
      },
      payment: {
        dailyRate: 450,
        rentalDays: 3,
        baseAmount: 1350,
        insuranceAmount: 120,
        addonAmount: 0,
        adminFee: 35,
        otherCharges: 0,
        discountAmount: 200,
        taxAmount: 145,
        totalAmount: 1450,
        paidAmount: 1450,
        remainingAmount: 0,
        currency: 'SAR',
        paymentStatus: 'paid',
        paymentMethod: 'مدى / أونلاين',
      },
      discounts: {
        couponCode: 'TGWELCOME',
        discountType: 'fixed',
        discountAmount: 200,
        validUntil: isoOffset(60 * 24 * 15),
        pointsUsed: 500,
        pointsValue: 50,
        pointsBalanceBefore: 1200,
        pointsBalanceAfter: 700,
        transactionRef: 'PTS-88421-A',
        offerName: 'خصم عملاء المطار',
        currency: 'SAR',
      },
      notes: 'طلب استلام سريع عند بوابة الصالة 5',
    },
    // 2. Overdue Dropoff (Tier 2)
    {
      id: 'bk-02',
      bookingNumber: 'RG-88390',
      sourceId: 'src_88390',
      customerId: 'cust-03',
      customerName: 'خالد إبراهيم الدوسري',
      customerPhone: '00966543219876',
      customerNationalId: '1049981204',
      bookingStatus: 'active',
      pickupExecutionStatus: 'completed',
      dropoffExecutionStatus: 'not_started',
      extensionStatus: 'none',
      createdAt: isoOffset(-60 * 72),
      pickupAt: isoOffset(-60 * 50),
      dropoffAt: isoOffset(-95), // 95 minutes overdue dropoff!
      sourceUpdatedAt: isoOffset(-25),
      vehicle: {
        make: 'هيونداي',
        model: 'سوناتا سمارت',
        year: 2025,
        plateNumber: 'د هـ و 7710',
        category: 'سيدان متوسطة',
        branch: 'فرع العليا - الرياض',
      },
      payment: {
        totalAmount: 2100,
        paidAmount: 1500,
        currency: 'SAR',
        paymentStatus: 'partial',
        paymentMethod: 'بطاقة ائتمانية',
      },
      notes: 'تم التواصل الأول قبل ساعة ولم يصل العميل للفرع بعد.',
    },
    // 3. Upcoming Pickup in 12 minutes (Tier 3)
    {
      id: 'bk-03',
      bookingNumber: 'RG-88435',
      sourceId: 'src_88435',
      customerId: 'cust-02',
      customerName: 'سارة محمد القحطاني',
      customerPhone: '0559876543',
      customerNationalId: '1092234187',
      customerEmail: 'sara.qahtani@example.sa',
      bookingStatus: 'confirmed',
      pickupExecutionStatus: 'not_started',
      dropoffExecutionStatus: 'not_started',
      extensionStatus: 'none',
      createdAt: isoOffset(-60 * 6),
      pickupAt: isoOffset(12),
      dropoffAt: isoOffset(60 * 24 * 3),
      sourceUpdatedAt: isoOffset(-8),
      pickupLocation: 'فرع التحلية — جدة',
      returnLocation: 'مطار الملك عبدالعزيز — جدة',
      vehicle: {
        make: 'لكزس',
        model: 'ES 350',
        year: 2026,
        plateNumber: 'ح ط ي 9090',
        category: 'فاخرة',
        branch: 'فرع التحلية - جدة',
        companyName: 'توب قن لتأجير السيارات',
      },
      payment: {
        dailyRate: 1100,
        rentalDays: 3,
        baseAmount: 3300,
        insuranceAmount: 250,
        addonAmount: 100,
        adminFee: 50,
        discountAmount: 330,
        taxAmount: 230,
        totalAmount: 3600,
        paidAmount: 3600,
        remainingAmount: 0,
        currency: 'SAR',
        paymentStatus: 'paid',
        paymentMethod: 'Apple Pay',
      },
      discounts: {
        couponCode: 'VIP10',
        discountType: 'percentage',
        discountPercent: 10,
        discountAmount: 330,
        validUntil: isoOffset(60 * 24 * 30),
        offerName: 'عرض الفئة الفاخرة',
        currency: 'SAR',
      },
    },
    // 4. Upcoming Dropoff in 28 minutes (Tier 3)
    {
      id: 'bk-04',
      bookingNumber: 'RG-88374',
      sourceId: 'src_88374',
      customerId: 'cust-04',
      customerName: 'أحمد محمود الشريف',
      customerPhone: '+201012345678',
      customerNationalId: '29104152100482',
      customerEmail: 'ahmed.sherif@example.eg',
      bookingStatus: 'active',
      pickupExecutionStatus: 'completed',
      dropoffExecutionStatus: 'in_progress',
      extensionStatus: 'none',
      createdAt: isoOffset(-60 * 96),
      pickupAt: isoOffset(-60 * 72),
      dropoffAt: isoOffset(28),
      sourceUpdatedAt: isoOffset(-12),
      vehicle: {
        make: 'كيا',
        model: 'K5',
        year: 2025,
        plateNumber: 'ك ل م 3319',
        category: 'سيدان',
        branch: 'مطار الملك عبدالعزيز - جدة',
      },
      payment: {
        totalAmount: 1890,
        paidAmount: 1890,
        currency: 'SAR',
        paymentStatus: 'paid',
        paymentMethod: 'فيزا دولية',
      },
    },
    // 5. Pending Booking (Tier 4)
    {
      id: 'bk-05',
      bookingNumber: 'RG-88442',
      sourceId: 'src_88442',
      customerId: 'cust-05',
      customerName: 'نورة سعد الشهري',
      customerPhone: '561122334',
      customerNationalId: '1103349012',
      bookingStatus: 'pending',
      pickupExecutionStatus: 'not_started',
      dropoffExecutionStatus: 'not_started',
      extensionStatus: 'none',
      createdAt: isoOffset(-35),
      pickupAt: isoOffset(60 * 3),
      dropoffAt: isoOffset(60 * 24 * 2),
      sourceUpdatedAt: isoOffset(-5),
      vehicle: {
        make: 'مازدا',
        model: 'CX-5',
        year: 2025,
        plateNumber: 'ن س ع 6120',
        category: 'SUV مدمجة',
        branch: 'فرع الخبر الرئيسي',
      },
      payment: {
        totalAmount: 1620,
        paidAmount: 0,
        currency: 'SAR',
        paymentStatus: 'unpaid',
        paymentMethod: 'الدفع عند الاستلام',
      },
      notes: 'بانتظار مطابقة رخصة القيادة واعتماد الحجز',
    },
    // 6. Newly Created Booking (Tier 5)
    {
      id: 'bk-06',
      bookingNumber: 'RG-88449',
      sourceId: 'src_88449',
      customerId: 'cust-08',
      customerName: 'فيصل عبدالعزيز الغامدي',
      customerPhone: '+966598877665',
      customerNationalId: '1066128940',
      bookingStatus: 'created',
      pickupExecutionStatus: 'not_started',
      dropoffExecutionStatus: 'not_started',
      extensionStatus: 'none',
      createdAt: isoOffset(-14),
      pickupAt: isoOffset(60 * 5),
      dropoffAt: isoOffset(60 * 24 * 4),
      sourceUpdatedAt: isoOffset(-4),
      vehicle: {
        make: 'جي إم سي',
        model: 'يوكن SLT',
        year: 2026,
        plateNumber: 'ف ص ق 8004',
        category: 'دفع رباعي عائلية',
        branch: 'مطار الملك خالد - الرياض',
      },
      payment: {
        totalAmount: 5400,
        paidAmount: 2700,
        currency: 'SAR',
        paymentStatus: 'partial',
        paymentMethod: 'تحويل بنكي',
      },
    },
    // 7. Auto-Extended from Source
    {
      id: 'bk-07',
      bookingNumber: 'RG-88310',
      sourceId: 'src_88310',
      customerId: 'cust-06',
      customerName: 'تركي ناصر الحربي',
      customerPhone: '+966 53 441 8820',
      customerNationalId: '1077213345',
      bookingStatus: 'active',
      pickupExecutionStatus: 'completed',
      dropoffExecutionStatus: 'not_started',
      extensionStatus: 'source_extended',
      createdAt: isoOffset(-60 * 24 * 5),
      pickupAt: isoOffset(-60 * 24 * 4),
      originalDropoffAt: isoOffset(-60 * 10),
      dropoffAt: isoOffset(60 * 38),
      pickupLocation: 'فرع العليا — الرياض',
      returnLocation: 'فرع العليا — الرياض',
      sourceUpdatedAt: isoOffset(-60),
      extensions: [
        {
          id: 'ext-rg-88310-1',
          extendedAt: isoOffset(-60 * 20),
          previousDropoffAt: isoOffset(-60 * 10),
          newDropoffAt: isoOffset(60 * 14),
          durationHours: 24,
          amount: 1200,
          currency: 'SAR',
          status: 'confirmed',
          source: 'rental_gate',
          confirmedAt: isoOffset(-60 * 19),
          apiReference: 'RG-EXT-88310-01',
          recordedAt: isoOffset(-60 * 19),
        },
        {
          id: 'ext-rg-88310-2',
          extendedAt: isoOffset(-60 * 2),
          previousDropoffAt: isoOffset(60 * 14),
          newDropoffAt: isoOffset(60 * 38),
          durationHours: 24,
          amount: 1200,
          currency: 'SAR',
          status: 'confirmed',
          source: 'rental_gate',
          confirmedAt: isoOffset(-60),
          apiReference: 'RG-EXT-88310-02',
          recordedAt: isoOffset(-60),
        },
      ],
      vehicle: {
        make: 'مرسيدس',
        model: 'E200 AMG',
        year: 2025,
        plateNumber: 'ر ش ت 1002',
        category: 'فاخرة',
        branch: 'فرع العليا - الرياض',
        companyName: 'توب قن لتأجير السيارات',
      },
      payment: {
        dailyRate: 1200,
        rentalDays: 4,
        baseAmount: 4800,
        insuranceAmount: 350,
        addonAmount: 0,
        extensionFee: 2400,
        adminFee: 50,
        otherCharges: 0,
        discountAmount: 0,
        taxAmount: 200,
        totalAmount: 7800,
        paidAmount: 7800,
        remainingAmount: 0,
        currency: 'SAR',
        paymentStatus: 'paid',
        paymentMethod: 'بطاقة ائتمانية',
      },
      notes: 'تمديد تلقائي مؤكد من مصدر Rental Gate لمدة 48 ساعة إضافية (فترتان × 24 ساعة).',
    },
    // 8. Overdue Pickup #2 with Data Integrity Issue (Tier 1 + Tier 6)
    {
      id: 'bk-08',
      bookingNumber: 'RG-88418',
      sourceId: 'src_88418',
      customerId: 'cust-09',
      customerName: 'مها راشد الزهراني',
      customerPhone: '+971504433221',
      customerEmail: 'maha.z@example.ae',
      bookingStatus: 'confirmed',
      pickupExecutionStatus: 'not_started',
      dropoffExecutionStatus: 'not_started',
      extensionStatus: 'none',
      createdAt: isoOffset(-60 * 26),
      pickupAt: isoOffset(-18),
      dropoffAt: isoOffset(60 * 72),
      sourceUpdatedAt: isoOffset(-10),
      dataIntegrityIssue: 'رقم الهوية / الجواز مفقود من استجابة المصدر',
      vehicle: {
        make: 'نيسان',
        model: 'باترول بلاتينيوم',
        year: 2025,
        plateNumber: 'ب ت ث 5541',
        category: 'SUV فاخرة',
        branch: 'فرع الخبر الرئيسي',
      },
      payment: {
        totalAmount: 4200,
        paidAmount: 4200,
        currency: 'SAR',
        paymentStatus: 'paid',
        paymentMethod: 'بطاقة دولية',
      },
    },
    // 9. Completed Booking (Past dates, MUST NOT be marked overdue!)
    {
      id: 'bk-09',
      bookingNumber: 'RG-88205',
      sourceId: 'src_88205',
      customerId: 'cust-01',
      customerName: 'عبدالله بن فهد العتيبي',
      customerPhone: '+966501234567',
      customerNationalId: '1084521903',
      bookingStatus: 'completed',
      pickupExecutionStatus: 'completed',
      dropoffExecutionStatus: 'completed',
      extensionStatus: 'none',
      createdAt: isoOffset(-60 * 24 * 8),
      pickupAt: isoOffset(-60 * 24 * 7),
      dropoffAt: isoOffset(-60 * 24 * 5),
      sourceUpdatedAt: isoOffset(-60 * 24 * 5),
      vehicle: {
        make: 'تويوتا',
        model: 'لاندكروزر GXR',
        year: 2025,
        plateNumber: 'س ش ص 2290',
        category: 'SUV فاخرة',
        branch: 'مطار الملك خالد - الرياض',
      },
      payment: {
        totalAmount: 3100,
        paidAmount: 3100,
        currency: 'SAR',
        paymentStatus: 'paid',
        paymentMethod: 'مدى',
      },
    },
    // 10. Cancelled Booking (Past date, MUST NOT enter overdue or reminders!)
    {
      id: 'bk-10',
      bookingNumber: 'RG-88355',
      sourceId: 'src_88355',
      customerId: 'cust-07',
      customerName: 'عبدالله ف. العتيبي (سجل مصدر إضافي)',
      customerPhone: '0501234567',
      bookingStatus: 'cancelled',
      pickupExecutionStatus: 'not_started',
      dropoffExecutionStatus: 'not_started',
      extensionStatus: 'none',
      createdAt: isoOffset(-60 * 24 * 3),
      pickupAt: isoOffset(-60 * 12),
      dropoffAt: isoOffset(60 * 24),
      sourceUpdatedAt: isoOffset(-60 * 15),
      vehicle: {
        make: 'هيونداي',
        model: 'إلنترا',
        year: 2025,
        plateNumber: 'ع غ ف 1190',
        category: 'اقتصادية',
        branch: 'فرع العليا - الرياض',
      },
      payment: {
        totalAmount: 680,
        paidAmount: 0,
        currency: 'SAR',
        paymentStatus: 'refunded',
        paymentMethod: 'مدى',
      },
      notes: 'ألغى العميل قبل الموعد بـ 3 ساعات.',
    },
    // 11. Rejected Booking (MUST NOT enter overdue!)
    {
      id: 'bk-11',
      bookingNumber: 'RG-88361',
      sourceId: 'src_88361',
      customerId: 'cust-05',
      customerName: 'نورة سعد الشهري',
      customerPhone: '561122334',
      customerNationalId: '1103349012',
      bookingStatus: 'rejected',
      pickupExecutionStatus: 'not_started',
      dropoffExecutionStatus: 'not_started',
      extensionStatus: 'none',
      createdAt: isoOffset(-60 * 24 * 2),
      pickupAt: isoOffset(-60 * 8),
      dropoffAt: isoOffset(60 * 48),
      sourceUpdatedAt: isoOffset(-60 * 20),
      vehicle: {
        make: 'فورد',
        model: 'توروس',
        year: 2025,
        plateNumber: 'ق ك ل 7430',
        category: 'سيدان تنفيذية',
        branch: 'فرع الخبر الرئيسي',
      },
      payment: {
        totalAmount: 1350,
        paidAmount: 0,
        currency: 'SAR',
        paymentStatus: 'unpaid',
      },
      notes: 'مرفوض لعدم استيفاء شرط العمر الأدنى للفئة المطلوبة.',
    },
    // 12. Missing from latest source pull (retained per non-deletion policy!)
    {
      id: 'bk-12',
      bookingNumber: 'RG-88289',
      sourceId: 'src_88289',
      customerId: 'cust-06',
      customerName: 'تركي ناصر الحربي',
      customerPhone: '+966 53 441 8820',
      customerNationalId: '1077213345',
      bookingStatus: 'confirmed',
      pickupExecutionStatus: 'completed',
      dropoffExecutionStatus: 'not_started',
      extensionStatus: 'none',
      createdAt: isoOffset(-60 * 24 * 4),
      pickupAt: isoOffset(-60 * 24 * 2),
      dropoffAt: isoOffset(60 * 24 * 3),
      sourceUpdatedAt: isoOffset(-60 * 24),
      missingFromSourceAt: isoOffset(-45),
      vehicle: {
        make: 'شيفروليه',
        model: 'تاهو RST',
        year: 2025,
        plateNumber: 'م ن هـ 3920',
        category: 'SUV عائلية',
        branch: 'فرع العليا - الرياض',
      },
      payment: {
        totalAmount: 4850,
        paidAmount: 4850,
        currency: 'SAR',
        paymentStatus: 'paid',
        paymentMethod: 'مدى',
      },
      notes: 'محفوظ محلياً وفق سياسة عدم الحذف التلقائي بعد غيابه في آخر مطابقة.',
    },
    // 13. Scheduled this week (upcoming in 40m)
    {
      id: 'bk-13',
      bookingNumber: 'RG-88450',
      sourceId: 'src_88450',
      customerId: 'cust-02',
      customerName: 'سارة محمد القحطاني',
      customerPhone: '0559876543',
      customerNationalId: '1092234187',
      bookingStatus: 'confirmed',
      pickupExecutionStatus: 'not_started',
      dropoffExecutionStatus: 'not_started',
      extensionStatus: 'none',
      createdAt: isoOffset(-90),
      pickupAt: isoOffset(42),
      dropoffAt: isoOffset(60 * 24 * 2),
      sourceUpdatedAt: isoOffset(-20),
      vehicle: {
        make: 'هوندا',
        model: 'أكورد هايبرد',
        year: 2026,
        plateNumber: 'و ي أ 6621',
        category: 'سيدان',
        branch: 'فرع التحلية - جدة',
      },
      payment: {
        totalAmount: 1580,
        paidAmount: 1580,
        currency: 'SAR',
        paymentStatus: 'paid',
        paymentMethod: 'Apple Pay',
      },
    },
    // 14. Pending booking for tomorrow (this week)
    {
      id: 'bk-14',
      bookingNumber: 'RG-88456',
      sourceId: 'src_88456',
      customerId: 'cust-08',
      customerName: 'فيصل عبدالعزيز الغامدي',
      customerPhone: '+966598877665',
      customerNationalId: '1066128940',
      bookingStatus: 'pending',
      pickupExecutionStatus: 'not_started',
      dropoffExecutionStatus: 'not_started',
      extensionStatus: 'none',
      createdAt: isoOffset(-55),
      pickupAt: isoOffset(60 * 22),
      dropoffAt: isoOffset(60 * 70),
      sourceUpdatedAt: isoOffset(-15),
      vehicle: {
        make: 'تويوتا',
        model: 'راف 4',
        year: 2025,
        plateNumber: 'ر ز ط 9044',
        category: 'SUV مدمجة',
        branch: 'مطار الملك خالد - الرياض',
      },
      payment: {
        totalAmount: 1750,
        paidAmount: 0,
        currency: 'SAR',
        paymentStatus: 'unpaid',
      },
    },
  ];

  const bookings: Booking[] = rawBookings.map((b) => ({
    ...b,
    dataFingerprint: computeBookingFingerprint(b),
  }));

  const bookingEvents: BookingEvent[] = [
    {
      id: 'evt-01',
      bookingId: 'bk-01',
      eventType: 'synced_new',
      summary: 'تم سحب الحجز #RG-88421 من Rental Gate API وتخزين بصمة البيانات.',
      actor: 'Sync Engine',
      createdAt: isoOffset(-60 * 18),
    },
    {
      id: 'evt-02',
      bookingId: 'bk-07',
      eventType: 'extended',
      summary: 'تمديد تلقائي من المصدر لمدة 48 ساعة مع الاحتفاظ بموعد التسليم الأصلي.',
      actor: 'Rental Gate API',
      createdAt: isoOffset(-60),
      previousValue: isoOffset(-60 * 10),
      newValue: isoOffset(60 * 38),
    },
    {
      id: 'evt-03',
      bookingId: 'bk-12',
      eventType: 'missing_from_source',
      summary: 'لم يظهر الحجز في آخر استجابة للمصدر — تم الإبقاء عليه محلياً وتمييزه للمراجعة.',
      actor: 'Reconciliation Engine',
      createdAt: isoOffset(-45),
    },
  ];

  // Build deterministic notifications from real bookings + operational alerts
  let notifications: SystemNotification[] = [
    {
      id: 'notif-overdue-1',
      uniqueKey: 'bk-01::pickup_overdue::active',
      eventType: 'pickup_overdue',
      severity: 'critical',
      title: 'تجاوز موعد الاستلام — #RG-88421',
      message: 'العميل عبدالله بن فهد العتيبي تجاوز موعد الاستلام منذ 47 دقيقة.',
      bookingId: 'bk-01',
      bookingNumber: 'RG-88421',
      createdAt: isoOffset(-40),
      deliveries: [
        { channel: 'in_app', status: 'delivered', attemptedAt: isoOffset(-40), detail: 'معروض في مركز العمليات' },
        { channel: 'sound', status: 'attempted', attemptedAt: isoOffset(-40), detail: 'تنبيه صوتي تشغيلي' },
      ],
    },
    {
      id: 'notif-overdue-2',
      uniqueKey: 'bk-02::dropoff_overdue::active',
      eventType: 'dropoff_overdue',
      severity: 'critical',
      title: 'تجاوز موعد التسليم — #RG-88390',
      message: 'العميل خالد إبراهيم الدوسري تجاوز موعد تسليم المركبة منذ 95 دقيقة.',
      bookingId: 'bk-02',
      bookingNumber: 'RG-88390',
      createdAt: isoOffset(-90),
      deliveries: [
        { channel: 'in_app', status: 'delivered', attemptedAt: isoOffset(-90) },
      ],
    },
    {
      id: 'notif-reconcile-1',
      uniqueKey: 'reconcile::mismatch::today',
      eventType: 'reconciliation_mismatch',
      severity: 'warning',
      title: 'اختلاف مطابقة مع المصدر (حجز واحد غير ظاهر)',
      message: 'العدد المحلي 14 مقابل 13 في آخر سحب — الحجز #RG-88289 محفوظ للمراجعة دون حذف.',
      bookingId: 'bk-12',
      bookingNumber: 'RG-88289',
      createdAt: isoOffset(-45),
      deliveries: [
        { channel: 'in_app', status: 'delivered', attemptedAt: isoOffset(-45) },
      ],
    },
  ];

  for (const b of bookings.slice(0, 6)) {
    notifications = reconcileBookingNotifications(notifications, b, nowIso, 5);
  }

  const syncJobs: SyncJob[] = [
    {
      id: 'job-001',
      type: 'latest',
      status: 'completed',
      startedAt: isoOffset(-4),
      finishedAt: isoOffset(-3.9),
      durationMs: 1420,
      totalDiscovered: 14,
      processedCount: 14,
      remainingCount: 0,
      addedCount: 2,
      updatedCount: 3,
      unchangedCount: 9,
      failedCount: 0,
      failureReasons: [],
      checkpointCursor: 'cp_20261230_1400',
      pagesFetched: 2,
    },
    {
      id: 'job-002',
      type: 'month',
      status: 'completed',
      targetParam: new Date().toISOString().slice(0, 7),
      startedAt: isoOffset(-120),
      finishedAt: isoOffset(-119.5),
      durationMs: 4820,
      totalDiscovered: 42,
      processedCount: 42,
      remainingCount: 0,
      addedCount: 14,
      updatedCount: 8,
      unchangedCount: 20,
      failedCount: 0,
      failureReasons: [],
      checkpointCursor: 'cp_month_complete',
      pagesFetched: 4,
    },
  ];

  const todayKey = new Date().toISOString().slice(0, 10);
  const yesterdayKey = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const reconciliations: ReconciliationRecord[] = [
    {
      id: 'rec-01',
      dateKey: todayKey,
      sourceCount: 13,
      localCount: 14,
      delta: -1,
      status: 'mismatch',
      probableCause: 'الحجز #RG-88289 لم يظهر في استجابة المصدر الأخيرة — تم الإبقاء عليه محلياً وفق سياسة عدم الحذف.',
      missingBookingNumbers: ['RG-88289'],
      checkedAt: isoOffset(-45),
    },
    {
      id: 'rec-02',
      dateKey: yesterdayKey,
      sourceCount: 18,
      localCount: 18,
      delta: 0,
      status: 'matched',
      missingBookingNumbers: [],
      checkedAt: isoOffset(-60 * 12),
    },
  ];

  const defaultBaseUrl = 'https://api.rentalgate.net/api';
  const initialToken = process.env.RENTAL_GATE_API_TOKEN?.trim() || '';
  const hasInitialToken = initialToken.length > 0;
  const encryptedCredential = hasInitialToken ? encryptSecret(initialToken) : null;

  const integration: IntegrationCredentialState = {
    baseUrl: defaultBaseUrl,
    hasToken: hasInitialToken,
    maskedToken: hasInitialToken ? maskToken(initialToken) : null,
    tokenStatus: hasInitialToken ? 'valid' : 'not_configured',
    authScheme: 'Bearer',
    supportsRefreshToken: false,
    refreshPolicyNote:
      'عند انتهاء صلاحية التوكن أدخل التوكن الجديد من هذه الصفحة وسيتم اختباره وتشفيره قبل استبدال القديم.',
    tokenUpdatedAt: hasInitialToken ? nowIso : undefined,
    lastTestedAt: undefined,
    lastSuccessfulConnectionAt: undefined,
    lastTestResult: undefined,
    authErrors: [],
  };

  const healthChecks: HealthCheckItem[] = [
    {
      id: 'hc-api',
      service: 'rental_gate_api',
      label: 'Rental Gate API',
      status: hasInitialToken ? 'healthy' : 'degraded',
      latencyMs: 0,
      checkedAt: isoOffset(-2),
      failureReason: hasInitialToken
        ? undefined
        : 'لم يتم إدخال توكن Rental Gate بعد — أضفه من الإعدادات ← تكامل Rental Gate.',
      technicalDetails: `Base URL: ${defaultBaseUrl} | Scheme: Bearer`,
    },
    {
      id: 'hc-db',
      service: 'database',
      label: 'قاعدة البيانات (PostgreSQL / Store)',
      status: 'healthy',
      latencyMs: 6,
      checkedAt: isoOffset(-2),
      technicalDetails: 'جاهز للعمل في الذاكرة أو عبر PostgreSQL عند ضبط DATABASE_URL',
    },
    {
      id: 'hc-auth',
      service: 'authentication',
      label: 'المصادقة وتشفير التوكن',
      status: 'healthy',
      latencyMs: 3,
      checkedAt: isoOffset(-2),
      technicalDetails: 'AES-256-GCM لتشفير التوكن + Scrypt للجلسات + Rate Limiting نشط',
    },
    {
      id: 'hc-sync',
      service: 'sync_engine',
      label: 'محرك المزامنة (Sync Engine)',
      status: 'healthy',
      latencyMs: 14,
      checkedAt: isoOffset(-2),
      technicalDetails: 'آخر Checkpoint: cp_20261230_1400 | القفل المتزامن: متاح',
    },
    {
      id: 'hc-cron',
      service: 'cron_scheduler',
      label: 'المجدول التلقائي (Cron)',
      status: 'healthy',
      latencyMs: 8,
      checkedAt: isoOffset(-1),
      technicalDetails: 'نقطة /api/cron/sync جاهزة ومحمية بـ CRON_SECRET',
    },
    {
      id: 'hc-push',
      service: 'web_push',
      label: 'قنوات التنبيه الفورية',
      status: 'healthy',
      latencyMs: 2,
      checkedAt: isoOffset(-2),
      technicalDetails: 'التنبيهات داخل النظام والصوت وإشعارات المتصفح جاهزة دون متغيرات إضافية',
    },
    {
      id: 'hc-sw',
      service: 'service_worker',
      label: 'Service Worker',
      status: 'healthy',
      latencyMs: 2,
      checkedAt: isoOffset(-2),
      technicalDetails: 'مسجل على النطاق /sw.js لدعم تنبيهات الخلفية والانتقال الفوري للنافذة',
    },
    {
      id: 'hc-blob',
      service: 'blob_storage',
      label: 'النسخ الاحتياطي (JSON Backup)',
      status: 'healthy',
      latencyMs: 11,
      checkedAt: isoOffset(-2),
      technicalDetails: 'تصدير واستعادة لقطات JSON متاحة من مركز النظام',
    },
  ];

  const incidents: IncidentRecord[] = [
    {
      id: 'INC-2026-001',
      title: 'اختلاف عددي في مطابقة المصدر (حجز واحد غير ظاهر)',
      service: 'sync_engine',
      severity: 'warning',
      status: 'investigating',
      openedAt: isoOffset(-45),
      summary: 'الحجز #RG-88289 لم يظهر في آخر استجابة للـ API وتم الاحتفاظ به محلياً دون حذف.',
    },
    {
      id: 'INC-2026-002',
      title: 'تأخير مؤقت في استجابة Rental Gate API (+1800ms)',
      service: 'rental_gate_api',
      severity: 'info',
      status: 'resolved',
      openedAt: isoOffset(-60 * 14),
      resolvedAt: isoOffset(-60 * 13.5),
      summary: 'تم تفعيل Exponential Backoff وإعادة المحاولة بنجاح دون فقد أي سجل.',
      resolutionNotes: 'استقر زمن الاستجابة تلقائياً.',
    },
  ];

  const auditLogs: AuditLogEntry[] = [
    {
      id: 'aud-01',
      action: 'SYSTEM_READY',
      actor: 'النظام',
      targetType: 'system',
      summary: hasInitialToken
        ? `تم تحميل توكن Rental Gate المشفر من متغيرات البيئة (${maskToken(initialToken)}).`
        : 'النظام جاهز — أضف توكن Rental Gate من الإعدادات ← تكامل Rental Gate لتفعيل المزامنة الحية.',
      createdAt: isoOffset(-15),
    },
    {
      id: 'aud-02',
      action: 'SYNC_COMPLETED',
      actor: 'Sync Engine',
      targetType: 'sync_jobs',
      targetId: 'job-001',
      summary: 'اكتملت مزامنة الأحدث: 14 مكتشف، 2 مضاف، 3 محدث، 0 فاشل.',
      createdAt: isoOffset(-4),
    },
  ];

  const savedFilters: SavedFilter[] = [
    {
      id: 'flt-01',
      name: 'حجوزات مطار الملك خالد النشطة',
      shared: true,
      query: {
        combinator: 'AND',
        conditions: [
          { id: 'c1', field: 'vehicleBranch', operator: 'contains', value: 'مطار الملك خالد' },
        ],
        createdRange: {},
        pickupRange: {},
        dropoffRange: {},
      },
      createdAt: isoOffset(-60 * 24 * 3),
      updatedAt: isoOffset(-60 * 24),
    },
    {
      id: 'flt-02',
      name: 'غير مدفوعة أو مدفوعة جزئياً',
      shared: false,
      query: {
        combinator: 'OR',
        conditions: [
          { id: 'c2', field: 'paymentStatus', operator: 'equals', value: 'unpaid' },
          { id: 'c3', field: 'paymentStatus', operator: 'equals', value: 'partial' },
        ],
        createdRange: {},
        pickupRange: {},
        dropoffRange: {},
      },
      createdAt: isoOffset(-60 * 24 * 2),
      updatedAt: isoOffset(-60 * 12),
    },
  ];

  const savedViews: SavedView[] = [
    {
      id: 'view-default',
      name: 'العرض التشغيلي الكامل',
      visibleColumns: ['bookingNumber', 'customer', 'pickup', 'dropoff', 'status', 'execution', 'vehicle', 'payment'],
      density: 'comfortable',
    },
    {
      id: 'view-rapid',
      name: 'المتابعة السريعة للمواعيد',
      visibleColumns: ['bookingNumber', 'customer', 'pickup', 'dropoff', 'status'],
      density: 'compact',
    },
  ];

  const envAdminPasscode = process.env.ADMIN_PASSCODE?.trim();

  return {
    bookings,
    bookingsGeneration: 1,
    bookingEvents,
    customers,
    customerMerges: [],
    syncJobs,
    syncCheckpoints: {
      latest: { cursor: 'cp_20261230_1400', updatedAt: isoOffset(-4), recordsCount: bookings.length },
    },
    reconciliations,
    notifications,
    healthChecks,
    incidents,
    auditLogs,
    savedFilters,
    savedViews,
    settings: createDefaultSettings(),
    integration,
    encryptedCredential,
    activeSyncLock: null,
    auth: {
      claimedAdminHash: envAdminPasscode ? hashPassword(envAdminPasscode) : null,
      sessions: new Map(),
      lockEnforced: Boolean(envAdminPasscode),
    },
  };
}

export const store: TopGunStoreState = seedStore();

export function bumpBookingsGeneration(): void {
  store.bookingsGeneration = (store.bookingsGeneration ?? 0) + 1;
}

export function addAuditLog(
  action: string,
  targetType: string,
  summary: string,
  actor = 'مدير العمليات',
  targetId?: string,
): void {
  store.auditLogs.unshift({
    id: `aud_${crypto.randomBytes(4).toString('hex')}`,
    action,
    actor,
    targetType,
    targetId,
    summary,
    createdAt: new Date().toISOString(),
  });
  if (store.auditLogs.length > 200) {
    store.auditLogs.length = 200;
  }
}

export function addBookingEvent(
  bookingId: string,
  eventType: BookingEvent['eventType'],
  summary: string,
  actor = 'مدير العمليات',
  previousValue?: string,
  newValue?: string,
): void {
  store.bookingEvents.unshift({
    id: `evt_${crypto.randomBytes(4).toString('hex')}`,
    bookingId,
    eventType,
    summary,
    actor,
    createdAt: new Date().toISOString(),
    previousValue,
    newValue,
  });
}
