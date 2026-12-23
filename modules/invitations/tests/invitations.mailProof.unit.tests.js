/**
 * Module dependencies.
 */
import { describe, test, expect } from '@jest/globals';

import { withMailProof, parseInviteToken, hasMailProof } from '../lib/invitations.mailProof.js';

/**
 * Mail proof (#4408): `<token>.<hmac>` in the invite email. Anything else is the plain token
 * (or no token at all): never proven, never a throw.
 */
describe('invitations mail proof:', () => {
  const token = 'a'.repeat(40);
  const invitation = { id: '65f000000000000000000001', token };
  const value = withMailProof(invitation);
  const proof = value.slice(token.length + 1);

  test('the emailed value is the token plus a hex proof, and proves its invitation', () => {
    expect(value).toMatch(new RegExp(`^${token}\\.[0-9a-f]{64}$`));
    expect(parseInviteToken(value)).toBe(token);
    expect(hasMailProof(value, invitation)).toBe(true);
  });

  test('it fits the OAuth invite cookie format (auth.controller oauthCall)', () => {
    expect(value).toMatch(/^[\w.-]{1,256}$/);
  });

  test('the proof is bound to the invitation id and to its token', () => {
    expect(hasMailProof(value, { ...invitation, id: '65f000000000000000000002' })).toBe(false);
    const other = { ...invitation, token: 'b'.repeat(40) };
    expect(hasMailProof(value, other)).toBe(false);
    expect(hasMailProof(`${other.token}.${proof}`, other)).toBe(false);
  });

  test.each([
    ['no proof', token],
    ['empty proof', `${token}.`],
    ['forged proof', `${token}.${'0'.repeat(64)}`],
    ['non-hex proof', `${token}.${'z'.repeat(64)}`],
    ['truncated proof', value.slice(0, -2)],
    ['valid proof then a tail', `${value}zz`],
    ['valid proof then a line break', `${value}\n`],
    ['several dots', `${value}.${proof}`],
    ['two dots before the proof', `${token}..${proof}`],
    ['very long proof', `${token}.${'a'.repeat(100000)}`],
  ])('%s → plain token, not proven', (_label, malformed) => {
    expect(parseInviteToken(malformed)).toBe(token);
    expect(hasMailProof(malformed, invitation)).toBe(false);
  });

  test.each([[undefined], [null], [''], ['.'], [`.${proof}`], [42], [[value]], [[value, value]], [{ $gt: '' }], [{ toString: () => value }]])(
    'no token in %j → null, not proven',
    (malformed) => {
      expect(parseInviteToken(malformed)).toBeNull();
      expect(hasMailProof(malformed, invitation)).toBe(false);
    },
  );
});
