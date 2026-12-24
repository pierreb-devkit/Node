/**
 * Module dependencies.
 */
import { jest, describe, test, beforeEach, afterEach, expect } from '@jest/globals';

/**
 * Unit tests for the uploads removeByOrganization (org-removal cleanup) and
 * removeAvatarsByUser (user-removal cleanup) services.
 */
describe('Uploads removal cleanup unit tests:', () => {
  let UploadsService;
  let mockRepository;
  let mockConfig;

  beforeEach(async () => {
    jest.resetModules();

    mockRepository = {
      removeByOrganization: jest.fn().mockResolvedValue({ deleted: 3 }),
      removeByUserAndKind: jest.fn().mockResolvedValue({ deleted: 1 }),
    };
    mockConfig = { uploads: { avatar: { kind: 'avatar' } } };

    jest.unstable_mockModule('../repositories/uploads.gridfs.repository.js', () => ({
      default: { createFromBuffer: jest.fn(), getStorage: jest.fn() },
    }));
    jest.unstable_mockModule('../../../config/index.js', () => ({ default: mockConfig }));
    jest.unstable_mockModule('../repositories/uploads.repository.js', () => ({ default: mockRepository }));

    UploadsService = (await import('../services/uploads.service.js')).default;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('delegates a valid organization id to the repository', async () => {
    await expect(UploadsService.removeByOrganization('507f1f77bcf86cd799439011')).resolves.toEqual({ deleted: 3 });
    expect(mockRepository.removeByOrganization).toHaveBeenCalledWith('507f1f77bcf86cd799439011');
  });

  test.each([[undefined], [null], [''], ['not-an-id']])(
    'throws and deletes nothing for an invalid organization id (%p)',
    async (orgId) => {
      await expect(UploadsService.removeByOrganization(orgId)).rejects.toThrow('invalid organization id');
      expect(mockRepository.removeByOrganization).not.toHaveBeenCalled();
    },
  );

  test('removeAvatarsByUser targets the user and the configured avatar kind', async () => {
    await expect(UploadsService.removeAvatarsByUser('507f1f77bcf86cd799439011')).resolves.toEqual({ deleted: 1 });
    expect(mockRepository.removeByUserAndKind).toHaveBeenCalledWith('507f1f77bcf86cd799439011', 'avatar');
  });

  test.each([[undefined], [null], [''], ['not-an-id']])('removeAvatarsByUser deletes nothing for an invalid user id (%p)', async (userId) => {
    await expect(UploadsService.removeAvatarsByUser(userId)).rejects.toThrow('invalid user id');
    expect(mockRepository.removeByUserAndKind).not.toHaveBeenCalled();
  });

  test('removeAvatarsByUser deletes nothing when no avatar kind is configured', async () => {
    mockConfig.uploads = {};
    await expect(UploadsService.removeAvatarsByUser('507f1f77bcf86cd799439011')).rejects.toThrow('avatar kind');
    expect(mockRepository.removeByUserAndKind).not.toHaveBeenCalled();
  });
});
