/**
 * Module dependencies.
 */
import { jest } from '@jest/globals';

/**
 * Mocks — must be declared before dynamic imports of the module under test.
 * jest.unstable_mockModule is the correct API for ES module mocking.
 */
const mockGetBrut = jest.fn();
const mockUpdateById = jest.fn().mockResolvedValue({});
const mockCountSigninAttempt = jest.fn().mockResolvedValue({});
jest.unstable_mockModule('../../users/services/users.service.js', () => ({
  default: { getBrut: mockGetBrut, updateById: mockUpdateById, countSigninAttempt: mockCountSigninAttempt },
}));

const mockBcryptCompare = jest.fn();
const mockBcryptHash = jest.fn();
jest.unstable_mockModule('bcrypt', () => ({
  default: {
    compare: (...args) => mockBcryptCompare(...args),
    hash: (...args) => mockBcryptHash(...args),
  },
}));

const mockZxcvbn = jest.fn();
jest.unstable_mockModule('zxcvbn', () => ({ default: (...args) => mockZxcvbn(...args) }));

jest.unstable_mockModule('../../../config/index.js', () => ({
  default: {
    whitelists: { users: { default: ['_id', 'id', 'firstName', 'lastName', 'email', 'roles', 'provider'] } },
    zxcvbn: { minimumScore: 3 },
  },
}));

// Dynamic import after mocks are registered
const { default: AuthService } = await import('../services/auth.service.js');

/**
 * Unit tests
 */
describe('Auth service unit tests:', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  // ---------------------------------------------------------------------------
  // removeSensitive
  // ---------------------------------------------------------------------------
  describe('removeSensitive()', () => {
    test('should return null when user is null', () => {
      expect(AuthService.removeSensitive(null)).toBeNull();
    });

    test('should return null when user is not an object', () => {
      expect(AuthService.removeSensitive('string')).toBeNull();
    });

    test('should strip fields not in the whitelist', () => {
      const user = { _id: '1', email: 'a@b.com', password: 'secret', roles: ['user'] };
      const result = AuthService.removeSensitive(user);
      expect(result.email).toBe('a@b.com');
      expect(result.password).toBeUndefined();
    });

    test('should pick only the provided custom keys when conf is supplied', () => {
      const user = { _id: '1', email: 'a@b.com', firstName: 'Joe', roles: ['user'] };
      const result = AuthService.removeSensitive(user, ['email']);
      expect(result).toEqual({ email: 'a@b.com' });
    });
  });

  // ---------------------------------------------------------------------------
  // re-exported bcrypt helpers
  // ---------------------------------------------------------------------------
  describe('re-exported bcrypt helpers', () => {
    test('hashPassword is re-exported and delegates to the helper', async () => {
      mockBcryptHash.mockResolvedValueOnce('$2b$hashed');
      const result = await AuthService.hashPassword('mypassword');
      expect(result).toBe('$2b$hashed');
      expect(mockBcryptHash).toHaveBeenCalledWith('mypassword', 10);
    });

    test('comparePassword is re-exported and delegates to the helper', async () => {
      mockBcryptCompare.mockResolvedValueOnce(true);
      const result = await AuthService.comparePassword('plain', 'hashed');
      expect(result).toBe(true);
      expect(mockBcryptCompare).toHaveBeenCalledWith('plain', 'hashed');
    });
  });

  // ---------------------------------------------------------------------------
  // authenticate
  // ---------------------------------------------------------------------------
  describe('authenticate()', () => {
    test('should throw when user is not found', async () => {
      mockGetBrut.mockResolvedValueOnce(null);
      await expect(AuthService.authenticate('a@b.com', 'pass')).rejects.toMatchObject({
        message: 'invalid user or password.',
        status: 401,
        code: 'UNAUTHORIZED',
      });
    });

    test('should run a dummy password compare on the unknown-user path to equalise timing (anti-enumeration)', async () => {
      // Unknown email: the service must still run a bcrypt compare against a
      // sentinel hash so response timing does not reveal whether the account
      // exists, THEN throw the same generic error as a wrong-password attempt.
      mockGetBrut.mockResolvedValueOnce(null);
      mockBcryptCompare.mockResolvedValueOnce(false);
      await expect(AuthService.authenticate('ghost@b.com', 'pass')).rejects.toThrow('invalid user or password.');
      expect(mockBcryptCompare).toHaveBeenCalledTimes(1);
      expect(mockBcryptCompare).toHaveBeenCalledWith(
        'pass',
        expect.stringMatching(/^\$2[aby]\$\d{2}\$.{53}$/)
      );
    });

    test('should return sanitised user when credentials are valid', async () => {
      const storedUser = { _id: '1', email: 'a@b.com', firstName: 'Joe', password: 'hashed', roles: ['user'], provider: 'local', save: jest.fn() };
      mockGetBrut.mockResolvedValueOnce(storedUser);
      mockBcryptCompare.mockResolvedValueOnce(true);
      const result = await AuthService.authenticate('a@b.com', 'plain');
      expect(result.email).toBe('a@b.com');
      expect(result.password).toBeUndefined();
    });

    test('should throw when password does not match', async () => {
      mockGetBrut.mockResolvedValueOnce({ _id: '1', email: 'a@b.com', password: 'hashed', save: jest.fn() });
      mockBcryptCompare.mockResolvedValueOnce(false);
      await expect(AuthService.authenticate('a@b.com', 'wrong')).rejects.toMatchObject({
        message: 'invalid user or password.',
        status: 401,
        code: 'UNAUTHORIZED',
      });
    });

    test.each([[''], [undefined]])('should take the same failed path for an account without a password (%p)', async (password) => {
      mockGetBrut.mockResolvedValueOnce({ _id: '1', email: 'a@b.com', provider: 'google', password });
      // An account without a password never signs in here, whatever the compare answers.
      mockBcryptCompare.mockResolvedValueOnce(true);
      await expect(AuthService.authenticate('a@b.com', 'pass')).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
      expect(mockBcryptCompare).toHaveBeenCalledTimes(1);
      expect(mockBcryptCompare).toHaveBeenCalledWith('pass', expect.stringMatching(/^\$2[aby]\$\d{2}\$.{53}$/));
      expect(mockCountSigninAttempt).toHaveBeenCalledWith('1', { maxAttempts: 5, lockUntil: expect.any(Date) });
    });

    test('should read maxAttempts as a number when it comes from an env var', async () => {
      const { default: config } = await import('../../../config/index.js');
      config.auth = { lockout: { maxAttempts: '3' } };
      try {
        mockGetBrut.mockResolvedValueOnce({ _id: '1', email: 'a@b.com', password: 'hashed' });
        mockBcryptCompare.mockResolvedValueOnce(false);
        await expect(AuthService.authenticate('a@b.com', 'wrong')).rejects.toMatchObject({ status: 401 });
        expect(mockCountSigninAttempt).toHaveBeenCalledWith('1', { maxAttempts: 3, lockUntil: expect.any(Date) });
      } finally {
        delete config.auth;
      }
    });

    test('should answer ACCOUNT_LOCKED without a compare when the attempt is not counted', async () => {
      mockGetBrut.mockResolvedValueOnce({ _id: '1', email: 'a@b.com', password: 'hashed', lockUntil: null });
      mockCountSigninAttempt.mockResolvedValueOnce(null);
      await expect(AuthService.authenticate('a@b.com', 'plain')).rejects.toMatchObject({
        status: 423,
        code: 'ACCOUNT_LOCKED',
        description: 'Account is locked. Try again in 30 minute(s).',
      });
      expect(mockBcryptCompare).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // checkPassword
  // ---------------------------------------------------------------------------
  describe('checkPassword()', () => {
    test('should return the password when score meets the minimum', () => {
      mockZxcvbn.mockReturnValueOnce({ score: 3, feedback: { suggestions: [] } });
      expect(AuthService.checkPassword('StrongPass1!')).toBe('StrongPass1!');
    });

    test('should throw AppError when score is below minimum', () => {
      mockZxcvbn.mockReturnValueOnce({ score: 1, feedback: { suggestions: ['Add more characters.'] } });
      expect(() => AuthService.checkPassword('weak')).toThrow('Password too weak.');
    });

    test('error details should include mapped suggestion objects', () => {
      mockZxcvbn.mockReturnValueOnce({ score: 2, feedback: { suggestions: ['Use a mix of letters.', 'Avoid common words.'] } });
      let thrownError;
      try {
        AuthService.checkPassword('medium');
      } catch (err) {
        thrownError = err;
      }
      expect(thrownError).toBeDefined();
      expect(thrownError.details).toEqual([{ message: 'Use a mix of letters.' }, { message: 'Avoid common words.' }]);
    });
  });

  // ---------------------------------------------------------------------------
  // generateRandomPassphrase
  // ---------------------------------------------------------------------------
  describe('generateRandomPassphrase()', () => {
    test('should return a string that passes the strength check', () => {
      mockZxcvbn.mockReturnValue({ score: 4, feedback: { suggestions: [] } });
      const result = AuthService.generateRandomPassphrase();
      expect(typeof result).toBe('string');
      expect(result.length).toBeGreaterThanOrEqual(20);
    });

    test('should throw when the generated password is too weak', () => {
      mockZxcvbn.mockReturnValue({ score: 0, feedback: { suggestions: ['Make it longer.'] } });
      expect(() => AuthService.generateRandomPassphrase()).toThrow('Password too weak.');
    });
  });
});

describe('AuthService.isSessionCurrent:', () => {
  const passwordChangedAt = new Date('2026-01-01T00:00:10.900Z');
  const second = Math.floor(passwordChangedAt.getTime() / 1000);

  test('should accept any session when the user has no password date', () => {
    expect(AuthService.isSessionCurrent({}, { iat: 1 })).toBe(true);
    expect(AuthService.isSessionCurrent({ passwordChangedAt: null }, {})).toBe(true);
  });

  test('should accept a session issued in the same second or later', () => {
    expect(AuthService.isSessionCurrent({ passwordChangedAt }, { iat: second })).toBe(true);
    expect(AuthService.isSessionCurrent({ passwordChangedAt }, { iat: second + 1 })).toBe(true);
  });

  test('should refuse an earlier session, or one without an issue date', () => {
    expect(AuthService.isSessionCurrent({ passwordChangedAt }, { iat: second - 1 })).toBe(false);
    expect(AuthService.isSessionCurrent({ passwordChangedAt }, {})).toBe(false);
  });
});
