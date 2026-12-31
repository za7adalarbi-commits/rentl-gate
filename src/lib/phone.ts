import type { SystemSettings } from '../types.ts';

const ARABIC_DIGITS = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
const PERSIAN_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];

/**
 * Converts Arabic-Indic and Eastern Arabic-Indic numerals to standard Western ASCII digits.
 */
export function convertArabicDigits(input: string): string {
  if (!input) return '';
  let output = input;
  for (let i = 0; i < 10; i++) {
    output = output.replaceAll(ARABIC_DIGITS[i], String(i));
    output = output.replaceAll(PERSIAN_DIGITS[i], String(i));
  }
  return output;
}

export const DEFAULT_CALLING_SETTINGS: SystemSettings['calling'] = {
  dialPrefix: '9',
  saudiLocalPrefix: '0',
  internationalPrefix: '00',
  supportedCountries: ['SA', 'EG', 'AE', 'KW', 'QA', 'BH', 'OM', 'JO'],
};

/**
 * Normalizes a phone number into canonical E.164-like digits for customer deduplication.
 * Saudi formats (+9665..., 009665..., 9665..., 05..., 5...) all normalize to +9665XXXXXXXX.
 */
export function normalizePhoneForDedup(rawPhone: string): string {
  const ascii = convertArabicDigits(rawPhone).trim();
  const hasLeadingPlus = ascii.startsWith('+');
  const digits = ascii.replace(/\D/g, '');
  if (!digits) return '';

  // Saudi local mobile: 5xxxxxxxx (9 digits)
  if (/^5\d{8}$/.test(digits)) {
    return `+966${digits}`;
  }
  // Saudi local mobile with 0: 05xxxxxxxx (10 digits)
  if (/^05\d{8}$/.test(digits)) {
    return `+966${digits.slice(1)}`;
  }
  // Saudi with 966: 9665xxxxxxxx or 96605xxxxxxxx
  if (/^9660?5\d{8}$/.test(digits)) {
    const localNine = digits.replace(/^9660?/, '');
    return `+966${localNine}`;
  }
  // Saudi with 00966: 009665xxxxxxxx or 0096605xxxxxxxx
  if (/^009660?5\d{8}$/.test(digits)) {
    const localNine = digits.replace(/^009660?/, '');
    return `+966${localNine}`;
  }

  // Generic international starting with 00
  if (digits.startsWith('00') && digits.length > 6) {
    return `+${digits.slice(2)}`;
  }

  return hasLeadingPlus ? `+${digits}` : `+${digits}`;
}

export interface FormattedCallNumber {
  dialString: string;
  telHref: string;
  isSaudi: boolean;
  normalized: string;
}

/**
 * Formats a customer phone number for direct PBX/dialer calling according to TOP GUN rules:
 * - Saudi numbers (+966, 00966, 966, 05xxxxxxxx, 5xxxxxxxx):
 *   +966501234567 -> 90501234567 (tel:90501234567)
 * - Other international numbers:
 *   dialPrefix (9) + internationalPrefix (00) + countryCode + number
 *   e.g. +201012345678 -> 900201012345678
 */
export function formatCallNumber(
  rawPhone: string,
  config: SystemSettings['calling'] = DEFAULT_CALLING_SETTINGS,
): FormattedCallNumber {
  const ascii = convertArabicDigits(rawPhone).trim();
  const digits = ascii.replace(/\D/g, '');
  const dialPrefix = convertArabicDigits(config.dialPrefix ?? '9').replace(/\D/g, '');
  const saudiLocalPrefix = convertArabicDigits(config.saudiLocalPrefix ?? '0').replace(/\D/g, '');
  const intlPrefix = convertArabicDigits(config.internationalPrefix ?? '00').replace(/\D/g, '');

  if (!digits) {
    return {
      dialString: '',
      telHref: '',
      isSaudi: false,
      normalized: '',
    };
  }

  let saudiSubscriber: string | null = null;
  if (/^009660?5\d{8}$/.test(digits)) {
    saudiSubscriber = digits.replace(/^009660?/, '');
  } else if (/^9660?5\d{8}$/.test(digits)) {
    saudiSubscriber = digits.replace(/^9660?/, '');
  } else if (/^05\d{8}$/.test(digits)) {
    saudiSubscriber = digits.slice(1);
  } else if (/^5\d{8}$/.test(digits)) {
    saudiSubscriber = digits;
  }

  if (saudiSubscriber) {
    const dialString = `${dialPrefix}${saudiLocalPrefix}${saudiSubscriber}`;
    return {
      dialString,
      telHref: `tel:${dialString}`,
      isSaudi: true,
      normalized: `+966${saudiSubscriber}`,
    };
  }

  // Non-Saudi international number
  const countryAndLocal = digits.startsWith('00') ? digits.slice(2) : digits;
  const dialString = `${dialPrefix}${intlPrefix}${countryAndLocal}`;
  return {
    dialString,
    telHref: `tel:${dialString}`,
    isSaudi: false,
    normalized: `+${countryAndLocal}`,
  };
}
