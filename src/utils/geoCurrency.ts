import type { CurrencyCode } from '../types/smm.ts';
import { CURRENCY_RATES } from './panelLogic.ts';

export type GeoDetectionSource =
  | 'manual'
  | 'geo_header'
  | 'accept_language'
  | 'timezone'
  | 'browser_locale'
  | 'fallback';

export interface GeoCurrencyDetection {
  countryCode: string | null;
  currency: CurrencyCode;
  source: GeoDetectionSource;
}

const EUROZONE_AND_EUR_COUNTRIES = new Set([
  'AD', // Andorra
  'AT', // Austria
  'BE', // Belgium
  'BL', // Saint Barthelemy
  'CY', // Cyprus
  'DE', // Germany
  'EE', // Estonia
  'ES', // Spain
  'FI', // Finland
  'FR', // France
  'GF', // French Guiana
  'GP', // Guadeloupe
  'GR', // Greece
  'HR', // Croatia
  'IE', // Ireland
  'IT', // Italy
  'LT', // Lithuania
  'LU', // Luxembourg
  'LV', // Latvia
  'MC', // Monaco
  'ME', // Montenegro
  'MF', // Saint Martin
  'MQ', // Martinique
  'MT', // Malta
  'NL', // Netherlands
  'PM', // Saint Pierre and Miquelon
  'PT', // Portugal
  'RE', // Reunion
  'SI', // Slovenia
  'SK', // Slovakia
  'SM', // San Marino
  'VA', // Vatican City
  'XK', // Kosovo
  'YT', // Mayotte
]);

const COUNTRY_TO_CURRENCY: Record<string, CurrencyCode> = {
  IN: 'INR',
  PK: 'PKR',
  GB: 'GBP',
  UK: 'GBP',
  GG: 'GBP',
  IM: 'GBP',
  JE: 'GBP',
  AE: 'AED',
  SA: 'SAR',
  BD: 'BDT',
  NP: 'NPR',
  CA: 'CAD',
  AU: 'AUD',
  SG: 'SGD',
  MY: 'MYR',
  ID: 'IDR',
  TR: 'TRY',
  BR: 'BRL',
  NG: 'NGN',
  US: 'USD',
  PR: 'USD',
  GU: 'USD',
  VI: 'USD',
  AS: 'USD',
};

const TIMEZONE_TO_COUNTRY: Record<string, string> = {
  'Asia/Kolkata': 'IN',
  'Asia/Calcutta': 'IN',
  'Asia/Karachi': 'PK',
  'Asia/Dhaka': 'BD',
  'Asia/Dacca': 'BD',
  'Asia/Kathmandu': 'NP',
  'Asia/Katmandu': 'NP',
  'Asia/Dubai': 'AE',
  'Asia/Riyadh': 'SA',
  'Asia/Singapore': 'SG',
  'Asia/Kuala_Lumpur': 'MY',
  'Asia/Kuching': 'MY',
  'Asia/Jakarta': 'ID',
  'Asia/Pontianak': 'ID',
  'Asia/Makassar': 'ID',
  'Asia/Ujung_Pandang': 'ID',
  'Asia/Jayapura': 'ID',
  'Europe/London': 'GB',
  'Europe/Belfast': 'GB',
  'Europe/Guernsey': 'GB',
  'Europe/Jersey': 'GB',
  'Europe/Isle_of_Man': 'GB',
  'Europe/Istanbul': 'TR',
  'Asia/Istanbul': 'TR',
  'Europe/Berlin': 'DE',
  'Europe/Busingen': 'DE',
  'Europe/Paris': 'FR',
  'Europe/Rome': 'IT',
  'Europe/Madrid': 'ES',
  'Atlantic/Canary': 'ES',
  'Africa/Ceuta': 'ES',
  'Europe/Amsterdam': 'NL',
  'Europe/Brussels': 'BE',
  'Europe/Vienna': 'AT',
  'Europe/Dublin': 'IE',
  'Europe/Lisbon': 'PT',
  'Atlantic/Madeira': 'PT',
  'Atlantic/Azores': 'PT',
  'Europe/Athens': 'GR',
  'Europe/Helsinki': 'FI',
  'Europe/Tallinn': 'EE',
  'Europe/Riga': 'LV',
  'Europe/Vilnius': 'LT',
  'Europe/Luxembourg': 'LU',
  'Europe/Malta': 'MT',
  'Europe/Bratislava': 'SK',
  'Europe/Ljubljana': 'SI',
  'Europe/Zagreb': 'HR',
  'Asia/Nicosia': 'CY',
  'Europe/Nicosia': 'CY',
  'Europe/Andorra': 'AD',
  'Europe/Monaco': 'MC',
  'Europe/San_Marino': 'SM',
  'Europe/Vatican': 'VA',
  'Europe/Podgorica': 'ME',
  'America/Toronto': 'CA',
  'America/Vancouver': 'CA',
  'America/Edmonton': 'CA',
  'America/Winnipeg': 'CA',
  'America/Halifax': 'CA',
  'America/St_Johns': 'CA',
  'America/Regina': 'CA',
  'America/Moncton': 'CA',
  'America/Montreal': 'CA',
  'America/Sao_Paulo': 'BR',
  'America/Fortaleza': 'BR',
  'America/Recife': 'BR',
  'America/Manaus': 'BR',
  'America/Belem': 'BR',
  'America/Bahia': 'BR',
  'Africa/Lagos': 'NG',
  'America/New_York': 'US',
  'America/Chicago': 'US',
  'America/Denver': 'US',
  'America/Los_Angeles': 'US',
  'America/Phoenix': 'US',
  'America/Anchorage': 'US',
  'America/Detroit': 'US',
  'America/Boise': 'US',
  'Pacific/Honolulu': 'US',
};

const LANGUAGE_ONLY_COUNTRY_HINTS: Record<string, string> = {
  hi: 'IN',
  mr: 'IN',
  gu: 'IN',
  ta: 'IN',
  te: 'IN',
  kn: 'IN',
  ml: 'IN',
  or: 'IN',
  as: 'IN',
  ur: 'PK',
  ne: 'NP',
  tr: 'TR',
  id: 'ID',
  in: 'ID',
  ms: 'MY',
};

const GEO_HEADER_KEYS = [
  'x-vercel-ip-country',
  'cf-ipcountry',
  'x-appengine-country',
  'cloudfront-viewer-country',
  'fastly-geoip-countrycode',
  'x-country-code',
  'x-geo-country',
] as const;

export function isValidCurrencyCode(value: unknown): value is CurrencyCode {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(CURRENCY_RATES, value);
}

export function normalizeCountryCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(cleaned)) return null;
  if (cleaned === 'XX' || cleaned === 'T1' || cleaned === 'ZZ' || cleaned === 'XZ') {
    return null;
  }
  return cleaned;
}

export function mapCountryToCurrency(countryCode: string | null | undefined): CurrencyCode {
  const normalized = normalizeCountryCode(countryCode);
  if (!normalized) return 'USD';
  if (COUNTRY_TO_CURRENCY[normalized]) {
    return COUNTRY_TO_CURRENCY[normalized];
  }
  if (EUROZONE_AND_EUR_COUNTRIES.has(normalized)) {
    return 'EUR';
  }
  return 'USD';
}

export function extractCountryFromLocale(locale: string | null | undefined): string | null {
  if (typeof locale !== 'string') return null;
  const baseTag = locale.split(';')[0]?.trim();
  if (!baseTag) return null;

  const parts = baseTag.split(/[-_]/).filter(Boolean);
  for (let i = 1; i < parts.length; i += 1) {
    const part = parts[i];
    if (/^[A-Za-z]{2}$/.test(part)) {
      return normalizeCountryCode(part);
    }
  }

  const primary = parts[0]?.toLowerCase() ?? '';
  return LANGUAGE_ONLY_COUNTRY_HINTS[primary] ?? null;
}

export function detectCountryFromTimeZone(timeZone: string | null | undefined): string | null {
  if (typeof timeZone !== 'string') return null;
  const tz = timeZone.trim();
  if (!tz || tz === 'UTC' || tz === 'Etc/UTC' || tz === 'Etc/GMT' || tz === 'GMT') {
    return null;
  }
  if (TIMEZONE_TO_COUNTRY[tz]) {
    return TIMEZONE_TO_COUNTRY[tz];
  }
  if (tz.startsWith('Australia/')) return 'AU';
  if (tz.startsWith('America/Indiana/') || tz.startsWith('America/Kentucky/') || tz.startsWith('America/North_Dakota/')) {
    return 'US';
  }
  if (tz.startsWith('Canada/')) return 'CA';
  if (tz.startsWith('Brazil/')) return 'BR';
  if (tz.startsWith('US/')) return 'US';
  return null;
}

export function detectCountryAndCurrencyFromHeaders(
  headers: Record<string, string | string[] | undefined> | undefined
): { countryCode: string | null; currency: CurrencyCode | null; source: 'geo_header' | 'accept_language' | 'none' } {
  if (!headers) {
    return { countryCode: null, currency: null, source: 'none' };
  }

  const normalizedHeaders = new Map<string, string>();
  for (const [key, rawVal] of Object.entries(headers)) {
    const val = Array.isArray(rawVal) ? rawVal[0] : rawVal;
    if (typeof val === 'string' && val.trim()) {
      normalizedHeaders.set(key.toLowerCase(), val.trim());
    }
  }

  for (const headerName of GEO_HEADER_KEYS) {
    const country = normalizeCountryCode(normalizedHeaders.get(headerName));
    if (country) {
      return {
        countryCode: country,
        currency: mapCountryToCurrency(country),
        source: 'geo_header',
      };
    }
  }

  const acceptLanguage = normalizedHeaders.get('accept-language');
  if (acceptLanguage) {
    const candidates = acceptLanguage.split(',').map((entry) => entry.trim()).filter(Boolean);
    for (const candidate of candidates) {
      const country = extractCountryFromLocale(candidate);
      if (country) {
        return {
          countryCode: country,
          currency: mapCountryToCurrency(country),
          source: 'accept_language',
        };
      }
    }
  }

  return { countryCode: null, currency: null, source: 'none' };
}

export function detectCountryAndCurrencyFromBrowser(env?: {
  timeZone?: string | null;
  languages?: readonly string[] | null;
}): GeoCurrencyDetection {
  let tz = env?.timeZone;
  if (tz === undefined && typeof Intl !== 'undefined') {
    try {
      tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      tz = null;
    }
  }

  const tzCountry = detectCountryFromTimeZone(tz);
  if (tzCountry) {
    return {
      countryCode: tzCountry,
      currency: mapCountryToCurrency(tzCountry),
      source: 'timezone',
    };
  }

  let langs = env?.languages;
  if (langs === undefined && typeof navigator !== 'undefined') {
    langs =
      Array.isArray(navigator.languages) && navigator.languages.length > 0
        ? navigator.languages
        : navigator.language
          ? [navigator.language]
          : [];
  }

  if (langs && langs.length > 0) {
    for (const lang of langs) {
      const localeCountry = extractCountryFromLocale(lang);
      if (localeCountry) {
        return {
          countryCode: localeCountry,
          currency: mapCountryToCurrency(localeCountry),
          source: 'browser_locale',
        };
      }
    }
  }

  return {
    countryCode: null,
    currency: 'USD',
    source: 'fallback',
  };
}
