/**
 * Unit tests for the seed service.
 */
import { describe, test, expect } from '@jest/globals';

import seed from '../seed.js';

describe('seed service:', () => {
  test('waits for the old user to be removed before creating it again', async () => {
    const calls = [];
    const UserService = {
      get: async () => ({ id: '1' }),
      remove: async () => {
        await new Promise((resolve) => { setTimeout(resolve, 20); });
        calls.push('removed');
      },
      create: async (user) => {
        calls.push('created');
        return user;
      },
    };
    const AuthService = { generateRandomPassphrase: async () => 'test-passphrase' };

    const result = await seed.user({ email: 'seed@example.com' }, UserService, AuthService);

    expect(result).toHaveLength(1);
    expect(calls).toEqual(['removed', 'created']);
  });
});
