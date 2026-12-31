# Rental Gate → TOP GUN Field Mapping & Source-of-Truth Policy

This document is the authoritative mapping contract between the official **Rental Gate** reservation API (`GET /api/reservations/filter`), the **TOP GUN** backend normalization layer (`src/lib/createdReservations.ts`), PostgreSQL storage (`src/db/schema.sql`), browser IndexedDB cache (`src/lib/browserCache.ts`, schema `v2`), and the UI.

## Core Data Integrity Rules

1. **Authoritative Source**: Rental Gate is the sole source of truth for official reservation statuses, dates/times, counts, cancellation/rejection reasons, company names, and financial figures.
2. **Strict Non-Fabrication**:
   - Missing dates are **never** replaced with current time, DB insertion time, or another date field.
   - Missing `rawStatus` is **never** invented from the normalized internal `bookingStatus`.
   - Missing `paidAmount` is **never** assumed to equal `totalAmount` based on `paymentMethod`.
   - Missing `remainingAmount` is **never** computed locally as `totalAmount - paidAmount`.
   - Missing `paymentStatus` is **never** inferred from amounts.
   - Missing `currency` is **never** forced to `'SAR'`.
   - Missing cancellation/rejection reasons are **never** substituted with internal notes or generic guesses.
3. **Fallback UI Copy**:
   - General unavailable field: `غير متوفر`
   - Unavailable cancellation reason: `سبب الإلغاء غير متوفر في البيانات الرسمية`
   - Unavailable rejection reason: `سبب الرفض غير متوفر في البيانات الرسمية`
4. **Timezone Handling**:
   - Naive Rental Gate timestamps (`YYYY-MM-DDTHH:mm:ss` without offset/`Z`) are parsed explicitly as `Asia/Riyadh` (`+03:00`) before converting to UTC ISO strings.
   - Original unparsed timestamp strings from the API are retained in `booking.rawTimestamps`.
5. **Safe Updates & Truncation Protection**:
   - Incomplete/truncated API responses are flagged (`truncated: true`) and never silently overwrite valid records or count as `api_verified`.
   - Cache schema version was bumped to `2` to invalidate older browser caches created before non-fabrication fixes.

---

## Core Identifiers & Status Fields

| Logical Field | Rental Gate Candidate Keys | TypeScript Field (`Booking`) | PostgreSQL Column | UI Locations | Status |
|---|---|---|---|---|---|
| Booking Number | `booking_number`, `bookingNumber`, `booking_code`, `reservation_number`, `reference_number`, `order_number`, `contract_number`, `reference`, `code`, `reservationId`, `id` | `bookingNumber` | `booking_number` | Sticky column in Bookings table, Detail Drawer, Global Search, Created View | Verified (mapper active) |
| Source Record ID | `reservationId`, `reservation_id`, `id`, `source_id`, `sourceId` | `sourceId` | `source_id` | Internal dedup / reconciliation key | Verified |
| Official Raw Status | `status`, `rawStatus`, `raw_status`, `reservation_status`, `reservationStatus`, `booking_status`, `bookingStatus`, `state` | `officialStatus`, `rawStatus` | `raw_status` (nullable, indexed) | Directly beside `#bookingNumber` in table, mobile cards, Global Search, Created View, Detail Drawer | Verified (no fallback to internal status) |
| Operational Status | Mapped internally from `rawStatus` via `mapRawStatusToBookingStatus()` | `bookingStatus` | `booking_status` | Separate operational badge/column | Internal classification (kept separate from official status) |

---

## Customer Fields

| Logical Field | Rental Gate Candidate Keys | TypeScript Field (`Booking`) | PostgreSQL Column | UI Locations |
|---|---|---|---|---|
| Customer Name | `customer_name`, `customerName`, `renter_name`, `client_name`, `full_name`, `customer.{fullName,name,firstName+lastName}` | `customerName` | `customer_name` | Bookings table, Detail Drawer, Global Search |
| Customer Phone | `customer_phone`, `customerPhone`, `renterPhone`, `client_mobile`, `phone`, `mobile`, `customer.{phone,mobile,phoneRaw}` | `customerPhone` | `customer_phone` | Bookings table (toggleable column + under name), Detail Drawer |
| National ID | `customer_national_id`, `national_id`, `nationalId`, `id_number`, `customer.*` | `customerNationalId` | `customer_national_id` | Detail Drawer, Advanced Filter |
| Email | `customer_email`, `customerEmail`, `email`, `customer.email` | `customerEmail` | `customer_email` | Detail Drawer |

---

## Vehicle, Company & Branch Fields

| Logical Field | Rental Gate Candidate Keys | TypeScript Field (`Booking`) | PostgreSQL Column | UI Locations |
|---|---|---|---|---|
| Company Name | `vehicle.{companyArName,company_ar_name,companyNameAr,company_name,companyName,company,vendorName,companyEnName}`, flat `companyArName`, `company_ar_name`, `companyNameAr`, `rentalCompanyAr`, `companyEnName`, `companyName`, `rentalCompany`, `vendorName` | `vehicle.companyName` | `company_name` (indexed) | **Dedicated default-visible column** in Bookings table & Created View, searchable, filterable, Detail Drawer |
| Branch | `vehicle.{branchAr,branchNameAr,branch,branch_name,branchName,location}`, flat `receiveBranchArName`, `branchNameAr`, `receiveBranchEnName`, `branchName`, `branch` | `vehicle.branch` | `vehicle_json` | Bookings table (toggleable column + vehicle cell), Detail Drawer |
| Vehicle Make/Model/Year | `vehicle/vehicleInfo/car.{make,brand,model,name,year,modelYear}` or parsed `carNameAr`/`carNameEn` | `vehicle.make`, `vehicle.model`, `vehicle.year` | `vehicle_json` | Bookings table, Detail Drawer |
| Vehicle Category | `vehicle.{category,class,type,carCategory}` | `vehicle.category` | `vehicle_json` | Bookings table (toggleable column), Detail Drawer |
| Plate Number | `vehicle.{plate_number,plateNumber,plate}` | `vehicle.plateNumber` | `vehicle_json` | Expanded row, Detail Drawer |

---

## Date & Timestamp Fields

All raw strings are stored in `booking.rawTimestamps`. Missing core dates set `hasMissingCreatedAt` / `hasMissingPickupAt` / `hasMissingDropoffAt`.

| Logical Field | Rental Gate Candidate Keys | TypeScript Field (`Booking`) | PostgreSQL Column | Notes |
|---|---|---|---|---|
| Creation Date | `created_at`, `createdAt`, `createdDate`, `created_at_utc`, `reservationDate`, `reservation_date` | `createdAt` (`''` if missing) | `created_at_utc` | Never substituted with sync/DB time |
| Scheduled Pickup | `pickup_at`, `pickupAt`, `pickupDateTime`, `pickUpDate`, `start_date`, `startDate`, `pickup_date`, `pickupDate` | `pickupAt` (`''` if missing) | `pickup_at_utc` | Dual timezone display supported |
| Scheduled Return | `dropoff_at`, `dropoffAt`, `dropoffDateTime`, `dropOffDate`, `return_at`, `returnAt`, `end_date`, `endDate`, `return_date` | `dropoffAt` (`''` if missing) | `dropoff_at_utc` | Original return retained on extension |
| Actual Pickup | `actualPickupAt`, `actual_pickup_at`, `actualStartDate`, `actualPickUpDate`, `pickedUpAt` | `actualPickupAt` | `actual_pickup_at_utc` | Shown in Detail Drawer timeline & toggleable column |
| Actual Return | `actualDropoffAt`, `actual_dropoff_at`, `actualEndDate`, `actualDropOffDate`, `actualReturnDate`, `returnedAt` | `actualDropoffAt` | `actual_dropoff_at_utc` | No longer misused as `sourceUpdatedAt` |
| Source Last Updated | `updated_at`, `updatedAt`, `lastModifiedDate`, `source_updated_at` | `sourceUpdatedAt` | `source_updated_at_utc` | Falls back only to official `createdAt` (never `now()`) |

---

## Financial Fields (`payment_json` / `Booking.payment`)

All numeric fields are `number | undefined`. `undefined` renders as `غير متوفر`; `0` renders as an explicit zero from the API.

| Logical Field | Candidate Keys (`payment`/`pricing` or root) | TypeScript Field | UI Table Column |
|---|---|---|---|
| Base Amount | `base_amount`, `baseAmount`, `rentalAmount`, `subTotal`, `subtotal` | `payment.baseAmount` | `السعر الأساسي` (toggleable) |
| Daily Rate / Days | `daily_rate`/`dailyRate`, `rental_days`/`rentalDays`/`days` | `payment.dailyRate`, `payment.rentalDays` | Detail Drawer |
| Insurance / Addons / Admin / Other | `insuranceAmount`, `addonAmount`/`extrasAmount`, `adminFee`, `otherCharges`/`fees` | `payment.*` | Detail Drawer |
| Extension Fee | `extension_fee`, `extensionFee`, `extensionsTotal`, `extensions_total` | `payment.extensionFee` | `رسوم التمديد` (toggleable) |
| Discount Amount | `discount_amount`, `discountAmount`, `discount` | `payment.discountAmount` | `الخصم` (toggleable) |
| Tax / VAT Amount | `tax_amount`, `taxAmount`, `vat`, `vatAmount` | `payment.taxAmount` | `الضريبة` (toggleable) |
| Total Amount | `total_amount`, `totalAmount`, `totalPrice`, `total`, `amount` | `payment.totalAmount` | `الإجمالي` (toggleable, `undefined` sorts last) |
| Paid Amount | `paid_amount`, `paidAmount`, `paid` | `payment.paidAmount` | `المدفوع` (toggleable) |
| Remaining Amount | `remaining_amount`, `remainingAmount`, `balanceDue`, `dueAmount` | `payment.remainingAmount` | `المتبقي` (toggleable, never computed locally) |
| Refund Amount / Status | `refund_amount`/`refundAmount`, `refund_status`/`refundStatus` | `payment.refundAmount`, `payment.refundStatus` | Detail Drawer |
| Payment Status | `payment_status`, `paymentStatus` | `payment.paymentStatus` (normalized), `payment.paymentStatusRaw` (verbatim) | `حالة الدفع` (toggleable) |
| Payment Method | `payment_method`, `paymentMethod`, `payment_type`, `paymentType` | `payment.paymentMethod` | `طريقة الدفع` (toggleable, filterable) |
| Currency | `currency`, `currencyCode`, `currency_code` | `payment.currency` | Displayed beside amounts (never defaulted to `'SAR'`) |
| Transactions | `transactions`, `payments`, `paymentTransactions`, `paymentHistory` | `payment.transactions[]` | Detail Drawer Financial section |

---

## Cancellation & Rejection Fields

Stored separately from internal operational notes in `cancellation_json` / `rejection_json`.

| Logical Field | Cancellation Keys (`cancellation`/`cancelInfo`/`cancellationDetails` or root) | Rejection Keys (`rejection`/`decline`/`rejectionInfo`/`declineInfo` or root) |
|---|---|---|
| Timestamp | `cancelledAt`, `canceledAt`, `cancellationDate`, `cancelDate` | `rejectedAt`, `declinedAt`, `rejectionDate`, `declineDate` |
| Verbatim Reason | `cancellationReasonAr`/`cancellationReason`/`cancelReason` (Arabic preferred when both provided) | `rejectionReasonAr`/`rejectionReason`/`declineReason`/`rejectReason` |
| Description | `cancellationDescriptionAr`/`cancellationDescription`/`description` | `rejectionDescriptionAr`/`rejectionDescription`/`description` |
| Code / Category | `cancellationReasonCode`/`cancelCode`/`code` | `rejectionReasonCode`/`declineCode`/`code`, `rejectionCategory`/`category` |
| Official Notes | `cancellationNotes`/`cancelNotes`/`cancellationComment`/`notes` | `rejectionNotes`/`declineNotes`/`rejectionComment`/`notes` |
| Raw Status | `cancellationStatus`/`cancelStatus`/`status` | `rejectionStatus`/`declineStatus`/`status` |
| Source & Actor | `cancellationSource`/`cancelledBy` | `rejectionSource`/`rejectedBy`/`declinedBy` |
| References & History | `references`/`cancellationReferences`, `history`/`cancellationHistory` | `references`/`rejectionReferences`, `history`/`rejectionHistory` |

> **Verification Note**: Live Rental Gate API responses vary by account permissions and reservation status. Fields whose exact keys are not emitted by a given upstream endpoint remain `undefined` and are explicitly displayed as `غير متوفر` (or the required Arabic unavailable message for cancellation/rejection reasons). Run **المزامنة ← مطابقة البيانات (Reconciliation)** to inspect exact API-vs-local coverage for your connected Rental Gate account.
