/**
 * Module dependencies.
 *
 * Unit tests for auth.password.controller `forgot` handler.
 * Security regression guard:
 *   - Must return a UNIFORM response for both known and unknown emails (anti-enumeration, #3722).
 *   - Must answer before the token save and the mail, which run in the background.
 *   - A failed mail must give the same answer too (#3722 follow-up).
 */
import { jest, describe, test, expect, beforeEach } from '@jest/globals';

const UNIFORM_MSG = 'If that email exists, a reset link has been sent.';

describe('auth.password.controller.forgot — same answer for every email (#3722):', () => {
  let mockGetBrut;
  let mockIssueMailToken;
  let mockReleaseMailToken;
  let mockSendMail;
  let mockBcryptCompare;
  let mockErrorFn;
  let mockSuccessFn;

  beforeEach(() => {
    jest.resetModules();

    mockGetBrut = jest.fn();
    mockIssueMailToken = jest.fn();
    mockReleaseMailToken = jest.fn().mockResolvedValue(undefined);
    mockSendMail = jest.fn();
    mockBcryptCompare = jest.fn().mockResolvedValue(false);
    mockErrorFn = jest.fn().mockReturnValue(jest.fn());
    mockSuccessFn = jest.fn().mockReturnValue(jest.fn());

    jest.unstable_mockModule('../../../lib/services/logger.js', () => ({
      default: { warn: jest.fn(), error: jest.fn(), info: jest.fn() },
    }));

    jest.unstable_mockModule('../../../modules/users/services/users.service.js', () => ({
      default: { getBrut: mockGetBrut, issueMailToken: mockIssueMailToken, releaseMailToken: mockReleaseMailToken },
    }));

    jest.unstable_mockModule('../../../modules/auth/services/auth.service.js', () => ({
      default: {
        comparePassword: mockBcryptCompare,
        hashPassword: jest.fn().mockResolvedValue('$2b$hashed'),
        checkPassword: jest.fn((p) => p),
        generateRandomPassphrase: jest.fn().mockReturnValue('random-passphrase'),
      },
    }));

    jest.unstable_mockModule('../../../modules/auth/services/auth.signup.service.js', () => ({
      default: { provisionVerifiedUser: jest.fn() },
    }));

    jest.unstable_mockModule('../../../lib/helpers/mailer/index.js', () => ({
      default: {
        isConfigured: jest.fn().mockReturnValue(true),
        sendMail: mockSendMail,
      },
    }));

    jest.unstable_mockModule('../../../lib/helpers/getBaseUrl.js', () => ({
      default: jest.fn().mockReturnValue('http://localhost:3000'),
    }));

    jest.unstable_mockModule('../../../lib/helpers/errors.js', () => ({
      default: { getMessage: jest.fn().mockReturnValue('error') },
    }));

    jest.unstable_mockModule('../../../lib/helpers/responses.js', () => ({
      default: {
        success: mockSuccessFn,
        error: mockErrorFn,
      },
    }));

    jest.unstable_mockModule('../../../config/index.js', () => ({
      default: {
        jwt: { secret: 'test-secret', expiresIn: 3600 },
        cookie: { secure: false, sameSite: 'lax' },
        app: { title: 'Test App', contact: 'contact@test.com' },
      },
    }));
  });

  test('should return a UNIFORM 200 success response for an unknown email (no enumeration)', async () => {
    // Unknown user — getBrut returns null
    mockGetBrut.mockResolvedValueOnce(null);

    const { default: PasswordController } = await import('../controllers/auth.password.controller.js');
    const { default: responses } = await import('../../../lib/helpers/responses.js');

    const req = { body: { email: 'unknown@example.com' } };
    const res = {};

    await PasswordController.forgot(req, res);

    // Must NOT call responses.error with user-not-found detail
    const errorCalls = responses.error.mock.calls;
    const enumLeakCall = errorCalls.find(
      (call) => typeof call[3] === 'string' && (call[3].toLowerCase().includes('account') || call[3].toLowerCase().includes('email') || call[3].toLowerCase().includes('found')),
    );
    expect(enumLeakCall).toBeUndefined();

    // Must call responses.success with the EXACT uniform message
    expect(responses.success).toHaveBeenCalledWith(res, UNIFORM_MSG);
  });

  test('should return a UNIFORM success response for a known local user (same as unknown path)', async () => {
    const knownUser = {
      id: 'u1',
      email: 'known@example.com',
      provider: 'local',
      firstName: 'Jane',
      lastName: 'Doe',
      resetPasswordToken: 'tok123',
    };
    mockGetBrut.mockResolvedValueOnce(knownUser);
    mockIssueMailToken.mockResolvedValueOnce({ ...knownUser, resetPasswordToken: 'tok123', resetPasswordExpires: Date.now() + 3600000 });
    mockSendMail.mockResolvedValueOnce({ accepted: ['known@example.com'] });

    const { default: PasswordController } = await import('../controllers/auth.password.controller.js');
    const { default: responses } = await import('../../../lib/helpers/responses.js');

    const req = { body: { email: 'known@example.com' } };
    const res = {};

    await PasswordController.forgot(req, res);

    // Must call responses.success with the EXACT uniform message — regression guard against distinct responses
    expect(responses.success).toHaveBeenCalledWith(res, UNIFORM_MSG);
    // Must NOT call responses.error (no 400/422 for known local user)
    expect(responses.error).not.toHaveBeenCalled();
  });

  test('should NOT reveal OAuth provider in error response (no provider enumeration)', async () => {
    const oauthUser = {
      id: 'u2',
      email: 'oauth@example.com',
      provider: 'google',
      firstName: 'John',
      lastName: 'Smith',
    };
    mockGetBrut.mockResolvedValueOnce(oauthUser);

    const { default: PasswordController } = await import('../controllers/auth.password.controller.js');
    const { default: responses } = await import('../../../lib/helpers/responses.js');

    const req = { body: { email: 'oauth@example.com' } };
    const res = {};

    await PasswordController.forgot(req, res);

    // Must NOT leak the provider name (google, facebook, etc.)
    const errorCalls = responses.error.mock.calls;
    const providerLeakCall = errorCalls.find(
      (call) => typeof call[3] === 'string' && call[3].toLowerCase().includes('google'),
    );
    expect(providerLeakCall).toBeUndefined();

    // Must call responses.success with the EXACT uniform message
    expect(responses.success).toHaveBeenCalledWith(res, UNIFORM_MSG);
  });

  test('should return the UNIFORM success response even when sendMail throws (no enumeration oracle on mail failure)', async () => {
    const knownUser = {
      id: 'u3',
      email: 'mailfail@example.com',
      provider: 'local',
      firstName: 'Mail',
      lastName: 'Fail',
      resetPasswordToken: 'tok456',
    };
    mockGetBrut.mockResolvedValueOnce(knownUser);
    mockIssueMailToken.mockResolvedValueOnce({ ...knownUser, resetPasswordToken: 'tok456', resetPasswordExpires: Date.now() + 3600000 });
    // Simulate sendMail throwing (SMTP down, network error, etc.)
    mockSendMail.mockRejectedValueOnce(new Error('ECONNREFUSED: cannot connect to SMTP server'));

    const { default: PasswordController } = await import('../controllers/auth.password.controller.js');
    const { default: responses } = await import('../../../lib/helpers/responses.js');

    const req = { body: { email: 'mailfail@example.com' } };
    const res = {};

    await PasswordController.forgot(req, res);

    // Must NOT call responses.error — mail failure must not be distinguishable from success
    expect(responses.error).not.toHaveBeenCalled();
    // Must still return the exact uniform success message
    expect(responses.success).toHaveBeenCalledWith(res, UNIFORM_MSG);
  });

  test('should return the UNIFORM success response when sendMail returns a rejected result (not accepted)', async () => {
    const knownUser = {
      id: 'u4',
      email: 'notaccepted@example.com',
      provider: 'local',
      firstName: 'Not',
      lastName: 'Accepted',
      resetPasswordToken: 'tok789',
    };
    mockGetBrut.mockResolvedValueOnce(knownUser);
    mockIssueMailToken.mockResolvedValueOnce({ ...knownUser, resetPasswordToken: 'tok789', resetPasswordExpires: Date.now() + 3600000 });
    // Simulate sendMail returning a result without .accepted
    mockSendMail.mockResolvedValueOnce({ rejected: ['notaccepted@example.com'] });

    const { default: PasswordController } = await import('../controllers/auth.password.controller.js');
    const { default: responses } = await import('../../../lib/helpers/responses.js');

    const req = { body: { email: 'notaccepted@example.com' } };
    const res = {};

    await PasswordController.forgot(req, res);

    // Must NOT call responses.error — mail rejection must not be distinguishable from success
    expect(responses.error).not.toHaveBeenCalled();
    // Must still return the exact uniform success message
    expect(responses.success).toHaveBeenCalledWith(res, UNIFORM_MSG);
  });

  test('should hand a lookup failure to responses.error with no fixed status (#4304: the error decides, 500 when it has none)', async () => {
    const dbErr = new Error('db down');
    mockGetBrut.mockRejectedValueOnce(dbErr);

    const { default: PasswordController } = await import('../controllers/auth.password.controller.js');
    const { default: responses } = await import('../../../lib/helpers/responses.js');

    const res = {};
    await PasswordController.forgot({ body: { email: 'known@example.com' } }, res);

    expect(responses.error).toHaveBeenCalledWith(res, undefined, undefined, 'error');
    expect(mockErrorFn.mock.results[0].value).toHaveBeenCalledWith(dbErr);
    expect(responses.success).not.toHaveBeenCalled();
    expect(mockIssueMailToken).not.toHaveBeenCalled();
  });

  describe('answers first, then does the account work', () => {
    const knownUser = { id: 'u5', email: 'first@example.com', provider: 'local' };
    const never = () => new Promise(() => {});

    /**
     * @desc Flush the pending promise callbacks.
     * @returns {Promise<void>}
     */
    const flush = () => new Promise((resolve) => { setImmediate(resolve); });

    test('should answer while the token save is still pending', async () => {
      mockGetBrut.mockResolvedValueOnce(knownUser);
      mockIssueMailToken.mockImplementationOnce(never);
      const { default: PasswordController } = await import('../controllers/auth.password.controller.js');

      PasswordController.forgot({ body: { email: knownUser.email } }, {});
      await flush();

      expect(mockIssueMailToken).toHaveBeenCalledTimes(1);
      expect(mockSuccessFn).toHaveBeenCalledWith({}, UNIFORM_MSG);
      expect(mockSuccessFn.mock.invocationCallOrder[0]).toBeLessThan(mockIssueMailToken.mock.invocationCallOrder[0]);
    });

    test('should answer while the mail is still being sent', async () => {
      mockGetBrut.mockResolvedValueOnce(knownUser);
      mockIssueMailToken.mockResolvedValueOnce(knownUser);
      mockSendMail.mockImplementationOnce(never);
      const { default: PasswordController } = await import('../controllers/auth.password.controller.js');

      PasswordController.forgot({ body: { email: knownUser.email } }, {});
      await flush();

      expect(mockSendMail).toHaveBeenCalledTimes(1);
      expect(mockSuccessFn).toHaveBeenCalledWith({}, UNIFORM_MSG);
    });

    test('should log a token-save failure and send no mail', async () => {
      mockGetBrut.mockResolvedValueOnce(knownUser);
      mockIssueMailToken.mockRejectedValueOnce(new Error('write conflict'));
      const { default: PasswordController } = await import('../controllers/auth.password.controller.js');
      const { default: logger } = await import('../../../lib/services/logger.js');

      await PasswordController.forgot({ body: { email: knownUser.email } }, {});

      expect(mockSuccessFn).toHaveBeenCalledWith({}, UNIFORM_MSG);
      expect(mockErrorFn).not.toHaveBeenCalled();
      expect(mockSendMail).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith('auth.password.forgot: reset mail failed', expect.objectContaining({ message: 'write conflict' }));
    });

    test('should log a mail failure', async () => {
      mockGetBrut.mockResolvedValueOnce(knownUser);
      mockIssueMailToken.mockResolvedValueOnce(knownUser);
      mockSendMail.mockRejectedValueOnce(new Error('mail down'));
      const { default: PasswordController } = await import('../controllers/auth.password.controller.js');
      const { default: logger } = await import('../../../lib/services/logger.js');

      await PasswordController.forgot({ body: { email: knownUser.email } }, {});

      expect(logger.error).toHaveBeenCalledWith('auth.password.forgot: reset mail failed', expect.objectContaining({ message: 'mail down' }));
      const [, , token] = mockIssueMailToken.mock.calls[0];
      expect(mockReleaseMailToken).toHaveBeenCalledWith(knownUser.id, 'resetPassword', token);
    });

    test('should give the same answer and send no mail when one just left', async () => {
      mockGetBrut.mockResolvedValueOnce(knownUser);
      mockIssueMailToken.mockResolvedValueOnce(null);
      const { default: PasswordController } = await import('../controllers/auth.password.controller.js');

      await PasswordController.forgot({ body: { email: knownUser.email } }, {});

      expect(mockSuccessFn).toHaveBeenCalledWith({}, UNIFORM_MSG);
      expect(mockSendMail).not.toHaveBeenCalled();
      expect(mockReleaseMailToken).not.toHaveBeenCalled();
    });
  });
});
