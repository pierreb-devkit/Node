/**
 * Module dependencies.
 */
import { describe, expect, test } from '@jest/globals';

import schema from '../models/organizations.schema.js';
import membershipSchema from '../models/organizations.membership.schema.js';

/**
 * Unit tests for organizations.schema.js
 */
describe('organizations.schema unit tests:', () => {
  test('Organization defaults meterExempt to false', () => {
    const result = schema.Organization.parse({
      name: 'Acme',
    });

    expect(result.meterExempt).toBe(false);
  });

  test('Organization accepts meterExempt=true', () => {
    const result = schema.Organization.parse({
      name: 'Acme',
      meterExempt: true,
    });

    expect(result.meterExempt).toBe(true);
  });
});

describe('organizations.membership.schema MembershipAdd:', () => {
  test.each([
    ['an email, trimmed', { email: ' ada@example.com ' }, { email: 'ada@example.com' }],
    ['a userId', { userId: 'u1', role: 'member' }, { userId: 'u1', role: 'member' }],
  ])('accepts %s', (_label, body, expected) => {
    expect(membershipSchema.MembershipAdd.safeParse(body).data).toEqual(expected);
  });

  test.each([
    ['neither an email nor a userId', { role: 'member' }],
    ['a malformed email', { email: 'nope' }],
    ['an object as email', { email: { $ne: null } }],
  ])('rejects %s', (_label, body) => {
    expect(membershipSchema.MembershipAdd.safeParse(body).success).toBe(false);
  });
});
