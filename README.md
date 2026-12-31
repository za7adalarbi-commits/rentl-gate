# TOP GUN — Smart Booking Operations & Monitoring Platform

**TOP GUN — CONTROL EVERY BOOKING. MISS NOTHING.**

منصة عربية متكاملة (RTL) لإدارة ومراقبة الحجوزات، متابعة مواعيد الاستلام والتسليم، اكتشاف التأخير تلقائياً، إرسال التنبيهات، وإدارة تكامل **Rental Gate API** بأمان تام من داخل النظام.

---

## البنية الهندسية (Vercel Production Architecture)

```
Browser (React RTL SPA + Live Monitor + Service Worker)
        │  API_URL (default: same-origin /api/*) + Authorization: Bearer (In-Memory)
        ▼
Vercel Serverless Function (api/index.ts → Express server/app.ts)
  ├── Strict CORS, Security Headers, Rate Limiting, Structured JSON Logging (Redacted)
  ├── PostgreSQL Persistence (server/db.ts + server/persistence.ts عبر DATABASE_URL فقط)
  ├── Persistent Sessions (SHA-256 hashed tokens in sessions table) & Scrypt Admin Auth
  ├── Rental Gate Integration Layer (SSRF Guard, AES-256-GCM Encrypted Token, Probe)
  ├── Sync Engine & Reconciliation Engine (Non-Destructive Source vs Local Comparison)
  └── Notification Engine (Unique Keys, Auto-Cancel on Reschedule/Cancellation)
```

---

## النشر على Vercel

1. اربط المستودع بمشروع جديد على **Vercel**.
2. إعدادات البناء تُقرأ تلقائياً من `vercel.json`:
   - **Framework**: `vite`
   - **Build Command**: `npm run build`
   - **Output Directory**: `dist`
   - **Serverless Function**: `api/index.ts` (لجميع طلبات `/api/*`)
   - **SPA Rewrite**: إعادة توجيه جميع المسارات المباشرة إلى `index.html`.
3. أنشئ قاعدة بيانات **PostgreSQL** خارجية (مثل **Neon** أو **Supabase** أو **Vercel Postgres** — لأن Vercel لا يستضيف PostgreSQL تلقائياً ضمن الاستضافة الأساسية).
   - يقوم الخادم بتهيئة الجداول الإضافية تلقائياً عند أول اتصال (`src/db/schema.sql` متوافق بالكامل أيضاً إذا رغبت بتطبيقه يدوياً).
4. أضف متغيرات البيئة الأساسية فقط في إعدادات Vercel (**Environment Variables**):
   - `DATABASE_URL` — رابط اتصال PostgreSQL (يبقى على Backend فقط ولا يُرسل للواجهة أبداً).
   - `TOKEN_ENCRYPTION_KEY` — مفتاح تشفير AES-256-GCM (64 حرفاً ست عشرياً) لحماية توكن Rental Gate في قاعدة البيانات.
   - `ADMIN_PASSCODE` — كلمة مرور المشغل للقفل وحماية الجلسات.
   - `RENTAL_GATE_API_TOKEN` — اختياري عند الإقلاع؛ يمكنك إضافته أو تغييره أو حذفه مباشرة من الإعدادات ← تكامل Rental Gate.
   - `CRON_SECRET` — اختياري لحماية مسار الجدولة `/api/cron/sync`.
   *(تم الاستغناء عن `API_URL`، و`CORS_ALLOWED_ORIGINS`، و`APP_URL`، و`RENTAL_GATE_API_BASE_URL`، و`VAPID_*` لأن النظام يعمل افتراضياً على نفس النطاق مع عنوان افتراضي لـ Rental Gate قابل للتعديل من الواجهة.)*
5. **ملاحظة Cron على Vercel**: ملف `vercel.json` مضبوط على جدولة يومية (`0 3 * * *`) ليتوافق مع خطة **Hobby** و**Pro**. لتشغيل السحب كل دقيقة (`* * * * *`) يلزم خطة **Vercel Pro**.

---

## التحقق السريع بعد النشر

- فحص صحة الخادم وقاعدة البيانات: `GET /api/health/ping`
- التحقق من عدم كشف أي أسرار في حزمة الواجهة (`dist/`)
- تسجيل الدخول بكلمة مرور المشغل (`ADMIN_PASSCODE`) والتحقق من استمرار الجلسة عبر الطلبات.

---

## الاختبارات الآلية والبناء

```bash
npm test
npm run lint
npm run build
```
