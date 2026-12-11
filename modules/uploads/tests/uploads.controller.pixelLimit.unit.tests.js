/**
 * Unit tests for the pixel cap of the uploads image route (getSharp).
 *
 * Runs the real sharp pipeline on real PNGs; only the uploads service (which
 * needs a live database at import time), the logger and the config are mocked.
 */
import { jest, describe, test, expect, beforeAll, beforeEach } from '@jest/globals';
import { PassThrough, Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import sharp from 'sharp';

const mockGetStream = jest.fn();

jest.unstable_mockModule('../services/uploads.service.js', () => ({
  default: { getStream: mockGetStream, get: jest.fn(), remove: jest.fn() },
}));
jest.unstable_mockModule('../../../lib/services/logger.js', () => ({
  default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));
jest.unstable_mockModule('../../../config/index.js', () => ({
  default: { uploads: { sharp: { blur: 8, limitInputPixels: 10000 } } },
}));

const { default: UploadsController } = await import('../controllers/uploads.controller.js');

/**
 * @desc Build a flat PNG of the given square size
 * @param {number} side - width and height in pixels
 * @returns {Promise<Buffer>} PNG bytes
 */
const png = (side) => sharp({ create: { width: side, height: side, channels: 3, background: 'red' } }).png().toBuffer();

/**
 * @desc Writable Express-like response collecting the piped body
 * @returns {Object} response double
 */
const buildRes = () => {
  const res = new PassThrough();
  const chunks = [];
  res.on('data', (chunk) => chunks.push(chunk));
  res.headersSent = false;
  res.set = jest.fn();
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn(() => res.end());
  res.body = () => Buffer.concat(chunks);
  return res;
};

/**
 * @desc Serve an image through getSharp and wait for the response to end
 * @param {Buffer} image - stored image bytes
 * @param {string|null} sharpOption - requested operation
 * @param {number|null} sharpSize - requested size
 * @returns {Promise<{res: Object, source: Readable}>} response double and source stream
 */
const serve = async (image, sharpOption = null, sharpSize = null) => {
  const source = Readable.from([image]);
  mockGetStream.mockResolvedValueOnce(source);
  const res = buildRes();
  await UploadsController.getSharp({ upload: { _id: 'u1', contentType: 'image/png' }, sharpSize, sharpOption }, res);
  await finished(res);
  return { res, source };
};

describe('Uploads getSharp pixel cap unit tests:', () => {
  let small;
  let large;

  beforeAll(async () => {
    small = await png(100); // 10 000 px: exactly the cap
    large = await png(101);
  });

  beforeEach(() => mockGetStream.mockReset());

  test.each([null, 'blur', 'bw', 'blur&bw'])('serves an image at the cap (operation: %s)', async (option) => {
    const { res } = await serve(small, option, 50);

    expect(res.status).not.toHaveBeenCalled();
    const meta = await sharp(res.body()).metadata();
    expect(meta.width).toBe(50);
  });

  test.each([null, 'blur', 'bw', 'blur&bw'])('answers 422 for an image over the cap (operation: %s)', async (option) => {
    const { res, source } = await serve(large, option, 50);

    expect(res.status).toHaveBeenCalledWith(422);
    expect(res.set).toHaveBeenLastCalledWith('Content-Type', 'application/json');
    expect(res.json).toHaveBeenCalledTimes(1);
    expect(source.destroyed).toBe(true);
  });

  test('applies to a request without a size', async () => {
    const { res } = await serve(large);

    expect(res.status).toHaveBeenCalledWith(422);
  });

  test.each([null, 'blur', 'bw', 'blur&bw'])('never enlarges an image (operation: %s)', async (option) => {
    const thin = await sharp({ create: { width: 2, height: 1000, channels: 3, background: 'red' } }).png().toBuffer();
    const { res } = await serve(thin, option, 64);

    const { width, height } = await sharp(res.body()).metadata();
    expect({ width, height }).toEqual({ width: 2, height: 1000 });
  });

  test.each([
    ['missing', undefined, 200],
    ['a string', '10000', 422],
  ])('works when the configured cap is %s', async (_name, value, status) => {
    const { default: config } = await import('../../../config/index.js');
    config.uploads.sharp.limitInputPixels = value;
    try {
      const { res } = await serve(large);
      if (status === 422) expect(res.status).toHaveBeenCalledWith(422);
      else expect(res.status).not.toHaveBeenCalled();
    } finally {
      config.uploads.sharp.limitInputPixels = 10000;
    }
  });

  test('ships a default cap in the module config', async () => {
    const { default: moduleConfig } = await import('../config/uploads.development.config.js');

    expect(moduleConfig.uploads.sharp.limitInputPixels).toBe(25000000);
  });
});
