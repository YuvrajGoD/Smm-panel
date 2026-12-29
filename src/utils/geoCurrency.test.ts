import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectCountryAndCurrencyFromBrowser,
  detectCountryAndCurrencyFromHeaders,
  detectCountryFromTimeZone,
  extractCountryFromLocale,
  isValidCurrencyCode,
  mapCountryToCurrency,
  normalizeCountryCode,
} from './geoCurrency';
import { handleGeo, handleSiteRoute } from '../../lib/server/siteHandlers';
import type { ApiRequest, ApiResponse } from '../../lib/server/security';

function makeMockResponse(): {
  res: ApiResponse;
  statusCode: number;
  headers: Record<string, string>;
  body: Record<string, unknown>;
} {
  const out = {
    statusCode: 0,
    headers: {} as Record<string, string>,
    body: {} as Record<string, unknown>,
    res: null as unknown as ApiResponse,
  };
  const resObj = {
    statusCode: 200,
    setHeader(name: string, value: string) {
      out.headers[name.toLowerCase()] = value;
    },
    status(code: number) {
      out.statusCode = code;
      return resObj;
    },
    json(payload: unknown) {
      out.body = payload as Record<string, unknown>;
      return resObj;
    },
    end(chunk?: string) {
      if (chunk) {
        out.body = JSON.parse(chunk) as Record<string, unknown>;
      }
    },
  };
  out.res = resObj as unknown as ApiResponse;
  return out;
}

test('normalizeCountryCode filters blank, invalid, and Tor/unknown codes', () => {
  assert.equal(normalizeCountryCode('in'), 'IN');
  assert.equal(normalizeCountryCode(' US '), 'US');
  assert.equal(normalizeCountryCode('XX'), null);
  assert.equal(normalizeCountryCode('T1'), null);
  assert.equal(normalizeCountryCode('ZZ'), null);
  assert.equal(normalizeCountryCode('USA'), null);
  assert.equal(normalizeCountryCode(undefined), null);
});

test('mapCountryToCurrency maps major regions, Eurozone, South Asia, GCC, and US fallback', () => {
  assert.equal(mapCountryToCurrency('IN'), 'INR');
  assert.equal(mapCountryToCurrency('PK'), 'PKR');
  assert.equal(mapCountryToCurrency('GB'), 'GBP');
  assert.equal(mapCountryToCurrency('UK'), 'GBP');
  assert.equal(mapCountryToCurrency('DE'), 'EUR');
  assert.equal(mapCountryToCurrency('FR'), 'EUR');
  assert.equal(mapCountryToCurrency('IT'), 'EUR');
  assert.equal(mapCountryToCurrency('ES'), 'EUR');
  assert.equal(mapCountryToCurrency('NL'), 'EUR');
  assert.equal(mapCountryToCurrency('IE'), 'EUR');
  assert.equal(mapCountryToCurrency('AE'), 'AED');
  assert.equal(mapCountryToCurrency('SA'), 'SAR');
  assert.equal(mapCountryToCurrency('BD'), 'BDT');
  assert.equal(mapCountryToCurrency('NP'), 'NPR');
  assert.equal(mapCountryToCurrency('CA'), 'CAD');
  assert.equal(mapCountryToCurrency('AU'), 'AUD');
  assert.equal(mapCountryToCurrency('SG'), 'SGD');
  assert.equal(mapCountryToCurrency('MY'), 'MYR');
  assert.equal(mapCountryToCurrency('ID'), 'IDR');
  assert.equal(mapCountryToCurrency('TR'), 'TRY');
  assert.equal(mapCountryToCurrency('BR'), 'BRL');
  assert.equal(mapCountryToCurrency('NG'), 'NGN');
  assert.equal(mapCountryToCurrency('US'), 'USD');
  assert.equal(mapCountryToCurrency('JP'), 'USD');
  assert.equal(mapCountryToCurrency(null), 'USD');
});

test('isValidCurrencyCode accepts supported currency codes and rejects invalid ones', () => {
  assert.equal(isValidCurrencyCode('INR'), true);
  assert.equal(isValidCurrencyCode('USD'), true);
  assert.equal(isValidCurrencyCode('EUR'), true);
  assert.equal(isValidCurrencyCode('GBP'), true);
  assert.equal(isValidCurrencyCode('PKR'), true);
  assert.equal(isValidCurrencyCode('XYZ'), false);
  assert.equal(isValidCurrencyCode(123), false);
});

test('extractCountryFromLocale parses region subtags and unambiguous language fallbacks', () => {
  assert.equal(extractCountryFromLocale('en-IN'), 'IN');
  assert.equal(extractCountryFromLocale('hi-IN'), 'IN');
  assert.equal(extractCountryFromLocale('ur-Arab-PK'), 'PK');
  assert.equal(extractCountryFromLocale('en_GB'), 'GB');
  assert.equal(extractCountryFromLocale('de-DE;q=0.9'), 'DE');
  assert.equal(extractCountryFromLocale('hi'), 'IN');
  assert.equal(extractCountryFromLocale('en'), null);
  assert.equal(extractCountryFromLocale('es-419'), null);
});

test('detectCountryFromTimeZone resolves IANA timezones accurately and ignores UTC', () => {
  assert.equal(detectCountryFromTimeZone('Asia/Kolkata'), 'IN');
  assert.equal(detectCountryFromTimeZone('Asia/Calcutta'), 'IN');
  assert.equal(detectCountryFromTimeZone('Asia/Karachi'), 'PK');
  assert.equal(detectCountryFromTimeZone('Europe/London'), 'GB');
  assert.equal(detectCountryFromTimeZone('Europe/Berlin'), 'DE');
  assert.equal(detectCountryFromTimeZone('Europe/Paris'), 'FR');
  assert.equal(detectCountryFromTimeZone('Asia/Dubai'), 'AE');
  assert.equal(detectCountryFromTimeZone('America/New_York'), 'US');
  assert.equal(detectCountryFromTimeZone('Australia/Sydney'), 'AU');
  assert.equal(detectCountryFromTimeZone('UTC'), null);
  assert.equal(detectCountryFromTimeZone('Etc/UTC'), null);
});

test('detectCountryAndCurrencyFromHeaders prioritizes proxy country headers over Accept-Language', () => {
  const vercelGeo = detectCountryAndCurrencyFromHeaders({
    'x-vercel-ip-country': 'IN',
    'accept-language': 'en-US,en;q=0.9',
  });
  assert.deepEqual(vercelGeo, { countryCode: 'IN', currency: 'INR', source: 'geo_header' });

  const cfGeo = detectCountryAndCurrencyFromHeaders({
    'cf-ipcountry': 'DE',
    'accept-language': 'en-US,en;q=0.9',
  });
  assert.deepEqual(cfGeo, { countryCode: 'DE', currency: 'EUR', source: 'geo_header' });

  const unknownHeaderWithLang = detectCountryAndCurrencyFromHeaders({
    'cf-ipcountry': 'XX',
    'accept-language': 'en-GB,en;q=0.8',
  });
  assert.deepEqual(unknownHeaderWithLang, { countryCode: 'GB', currency: 'GBP', source: 'accept_language' });

  const noHeaders = detectCountryAndCurrencyFromHeaders({});
  assert.deepEqual(noHeaders, { countryCode: null, currency: null, source: 'none' });
});

test('detectCountryAndCurrencyFromBrowser prefers timezone over locale and falls back to USD cleanly', () => {
  assert.deepEqual(
    detectCountryAndCurrencyFromBrowser({ timeZone: 'Asia/Kolkata', languages: ['en-US'] }),
    { countryCode: 'IN', currency: 'INR', source: 'timezone' }
  );
  assert.deepEqual(
    detectCountryAndCurrencyFromBrowser({ timeZone: 'UTC', languages: ['fr-FR', 'en-US'] }),
    { countryCode: 'FR', currency: 'EUR', source: 'browser_locale' }
  );
  assert.deepEqual(
    detectCountryAndCurrencyFromBrowser({ timeZone: 'UTC', languages: ['en'] }),
    { countryCode: null, currency: 'USD', source: 'fallback' }
  );
});

test('handleGeo and handleSiteRoute(route=geo) return country currency with private no-store cache', async () => {
  const mock = makeMockResponse();
  await handleGeo(
    {
      method: 'GET',
      headers: {
        'x-vercel-ip-country': 'GB',
        'x-forwarded-for': '203.0.113.11',
      },
    } as unknown as ApiRequest,
    mock.res
  );
  assert.equal(mock.statusCode, 200);
  assert.equal(mock.headers['cache-control'], 'private, no-store');
  assert.deepEqual(mock.body, {
    countryCode: 'GB',
    currency: 'GBP',
    source: 'geo_header',
  });

  const siteMock = makeMockResponse();
  await handleSiteRoute(
    {
      method: 'GET',
      query: { route: 'geo' },
      headers: {
        'cf-ipcountry': 'PK',
        'x-forwarded-for': '203.0.113.12',
      },
    } as unknown as ApiRequest,
    siteMock.res
  );
  assert.equal(siteMock.statusCode, 200);
  assert.deepEqual(siteMock.body, {
    countryCode: 'PK',
    currency: 'PKR',
    source: 'geo_header',
  });
});
