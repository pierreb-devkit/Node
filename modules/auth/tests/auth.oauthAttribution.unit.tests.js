/**
 * Module dependencies.
 */
import { describe, test, expect } from '@jest/globals';
import { parseOAuthAttribution } from '../services/auth.oauthAttribution.js';

/**
 * Unit tests — the attribution an OAuth signup carries through the provider's site (#4490).
 */
describe('parseOAuthAttribution:', () => {
  const full = {
    referrer: 'https://www.google.com/',
    landingPath: '/pricing?plan=pro',
    utmSource: 'news',
    utmMedium: 'email',
    utmCampaign: 'launch',
    utmTerm: 'vue',
    utmContent: 'banner',
  };

  test('returns a valid attribution as is', () => {
    expect(parseOAuthAttribution(JSON.stringify(full))).toEqual(full);
  });

  test('the size limit is 2500 characters once encoded', () => {
    const landingPath = `/${'a'.repeat(1700)}`;
    const utmTerm = 'é'.repeat(100);
    const base = JSON.stringify({ landingPath, utmTerm });
    const room = 2500 - encodeURIComponent(base).length;
    const fits = JSON.stringify({ landingPath: `${landingPath}${'a'.repeat(room)}`, utmTerm });
    const over = JSON.stringify({ landingPath: `${landingPath}${'a'.repeat(room + 1)}`, utmTerm });
    expect(parseOAuthAttribution(fits)).toEqual(JSON.parse(fits));
    expect(parseOAuthAttribution(over)).toBeUndefined();
  });

  test.each([
    ['another site', 'https://evil.example/x'],
    ['a protocol-relative address', '//evil.example/x'],
    ['a backslash address', '/\\evil.example/x'],
    ['a script', 'javascript:alert(1)'],
    ['a path with a line break', '/a\nb'],
  ])('drops a first page that is %s, keeps the rest', (_label, landingPath) => {
    expect(parseOAuthAttribution(JSON.stringify({ landingPath, utmSource: 'news' }))).toEqual({ utmSource: 'news' });
  });

  test.each([['javascript:alert(1)'], ['null/'], ['/path'], ['https://#'], ['https://[invalid]']])('drops the referrer %s, keeps the rest', (referrer) => {
    expect(parseOAuthAttribution(JSON.stringify({ referrer, landingPath: '/' }))).toEqual({ landingPath: '/' });
  });

  test.each([
    ['absent', undefined],
    ['repeated (array)', ['{"landingPath":"/"}', '{}']],
    ['an object, as cookie-parser reads a `j:` cookie', { landingPath: '/' }],
    ['not JSON', '{nope'],
    ['JSON null', 'null'],
    ['a JSON list', '[]'],
    ['empty', '{}'],
    ['only bad fields', '{"landingPath":"//evil.example"}'],
    ['an unknown key', '{"landingPath":"/","role":"admin"}'],
    ['a field that is not text', '{"landingPath":{"$gt":""}}'],
    ['a field over its limit', JSON.stringify({ utmSource: 'a'.repeat(257) })],
    ['too long for a cookie', JSON.stringify({ landingPath: `/${'a'.repeat(2000)}`, referrer: `https://example.com/${'a'.repeat(2000)}` })],
    ['too long once its escapes are read', `{"landingPath":"/${'\\u0800'.repeat(300)}"}`],
    ['too long for a cookie once encoded', JSON.stringify({ landingPath: `/${'"'.repeat(1000)}` })],
  ])('returns undefined when the value is %s', (_label, raw) => {
    expect(parseOAuthAttribution(raw)).toBeUndefined();
  });
});
