/**
 * Module dependencies.
 */
import mongoose from 'mongoose';

import { beforeAll, afterAll, describe, test, expect } from '@jest/globals';
import { bootstrap } from '../../../lib/app.js';
import mongooseService from '../../../lib/services/mongoose.js';

import { up } from '../migrations/20261224120000-users-drop-provider-tokens.js';

/**
 * Migration `20261224120000-users-drop-provider-tokens`, verified through the RAW collection driver.
 */
describe('Migration users-drop-provider-tokens:', () => {
  let users;
  const tokens = { accessToken: 'access-value', refreshToken: 'refresh-value' };
  const fixtures = {
    google: { provider: 'google', providerData: { sub: 'g1', picture: 'p', ...tokens } },
    apple: { provider: 'apple', providerData: { sub: 'a1', accessToken: null, refreshToken: null } },
    linked: { provider: 'local', additionalProvidersData: { google: { sub: 'g2', ...tokens }, apple: { sub: 'a2', ...tokens } } },
    other: { provider: 'other', providerData: { sub: 'o1', ...tokens }, additionalProvidersData: { other: { ...tokens } } },
    local: { provider: 'local', firstName: 'Ada' },
    empty: { provider: 'local', providerData: null },
  };
  const ids = Object.fromEntries(Object.keys(fixtures).map((key) => [key, new mongoose.Types.ObjectId()]));

  /**
   * @desc Read the fixture accounts by key, without their id and email
   * @returns {Promise<Object>} accounts
   */
  const read = async () => {
    const entries = await Promise.all(
      Object.entries(ids).map(async ([key, _id]) => [key, await users.findOne({ _id }, { projection: { _id: 0, email: 0 } })]),
    );
    return Object.fromEntries(entries);
  };

  beforeAll(async () => {
    await bootstrap();
    users = mongoose.connection.db.collection('users');
    await users.insertMany(
      Object.entries(fixtures).map(([key, fields]) => ({ _id: ids[key], email: `${key}-drop-tokens@example.com`, ...structuredClone(fields) })),
    );
  });

  afterAll(async () => {
    await users.deleteMany({ _id: { $in: Object.values(ids) } });
    await mongooseService.disconnect();
  });

  test('removes the Google and Apple tokens, keeps the rest, and can run twice', async () => {
    const expected = {
      google: { provider: 'google', providerData: { sub: 'g1', picture: 'p' } },
      apple: { provider: 'apple', providerData: { sub: 'a1' } },
      linked: { provider: 'local', additionalProvidersData: { google: { sub: 'g2' }, apple: { sub: 'a2' } } },
      other: fixtures.other,
      local: fixtures.local,
      empty: fixtures.empty,
    };
    await up();
    expect(await read()).toEqual(expected);
    await up();
    expect(await read()).toEqual(expected);
  });
});
