import { describe, it, expect } from 'vitest';
import {
  extractGeoCountry,
  geoHeadersAreTrusted,
  normalizeCountryCode,
  resolveBillingCountry,
} from '../../src/modules/pricing/country-resolution.service.js';

describe('country resolution', () => {
  describe('normalizeCountryCode', () => {
    it('accepts and upper-cases ISO alpha-2 codes', () => {
      expect(normalizeCountryCode(' za ')).toBe('ZA');
      expect(normalizeCountryCode('ng')).toBe('NG');
    });
    it('rejects non alpha-2 values and non-strings', () => {
      expect(normalizeCountryCode('Nigeria')).toBeNull();
      expect(normalizeCountryCode('ZAF')).toBeNull();
      expect(normalizeCountryCode(123)).toBeNull();
      expect(normalizeCountryCode(null)).toBeNull();
    });
  });

  describe('precedence', () => {
    it('uses an explicit customer selection above account and geo', () => {
      const result = resolveBillingCountry({
        explicitCountry: 'za',
        accountCountry: 'NG',
        geoCountry: 'KE',
      });
      expect(result.country).toBe('ZA');
      expect(result.currency).toBe('ZAR');
      expect(result.detectedBy).toBe('explicit');
      expect(result.isSupported).toBe(true);
    });

    it('uses the persisted account country before geolocation', () => {
      const result = resolveBillingCountry({
        accountCountry: 'GH',
        geoCountry: 'ZA',
      });
      expect(result.country).toBe('GH');
      expect(result.currency).toBe('GHS');
      expect(result.detectedBy).toBe('account');
    });

    it('uses a trusted geo country for an anonymous visitor', () => {
      const result = resolveBillingCountry({ geoCountry: 'ZA' });
      expect(result.country).toBe('ZA');
      expect(result.currency).toBe('ZAR');
      expect(result.detectedBy).toBe('geolocation');
    });

    it('falls back to the configured default when no signal exists', () => {
      const result = resolveBillingCountry({ defaultCountry: 'KE' });
      expect(result.country).toBe('KE');
      expect(result.currency).toBe('KES');
      expect(result.detectedBy).toBe('default');
    });
  });

  describe('unsupported and spoofed signals', () => {
    it('reports an unsupported explicit country without substituting another market', () => {
      const result = resolveBillingCountry({ explicitCountry: 'BR' });
      expect(result.country).toBe('BR');
      expect(result.isSupported).toBe(false);
      expect(result.currency).toBeNull();
      expect(result.availableCurrencies).toEqual([]);
    });

    it('ignores unknown geolocation sentinel codes', () => {
      const result = resolveBillingCountry({ geoCountry: 'XX', defaultCountry: 'NG' });
      expect(result.country).toBe('NG');
      expect(result.detectedBy).toBe('default');
    });
  });

  describe('extractGeoCountry', () => {
    it('does not trust headers by default', () => {
      expect(extractGeoCountry({ 'cf-ipcountry': 'ZA' }, false)).toBeNull();
      expect(geoHeadersAreTrusted({})).toBe(false);
      expect(geoHeadersAreTrusted({ TRUST_GEO_HEADERS: 'true' })).toBe(true);
    });

    it('only accepts validated codes from trusted edge headers', () => {
      expect(extractGeoCountry({ 'cf-ipcountry': 'ZA' }, true)).toBe('ZA');
      expect(extractGeoCountry({ 'x-vercel-ip-country': 'ke' }, true)).toBe('KE');
      expect(extractGeoCountry({ 'cf-ipcountry': 'script' }, true)).toBeNull();
      expect(extractGeoCountry({ 'cf-ipcountry': 'T1' }, true)).toBeNull();
    });
  });
});
