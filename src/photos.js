import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import multer from 'multer';
import sharp from 'sharp';
import { MAX_PHOTO_MB, MAX_PHOTOS } from './constants.js';

export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { files: MAX_PHOTOS, fileSize: MAX_PHOTO_MB * 1024 * 1024, fields: 40, fieldSize: 64 * 1024 },
}).array('photos', MAX_PHOTOS);

export class BadPhoto extends Error {}

// Re-encoding shrinks phone photos and drops their metadata, including the GPS location.
export async function savePhotos(dir, files) {
  const encoded = [];
  for (const file of files) {
    try {
      encoded.push(
        await sharp(file.buffer, { limitInputPixels: 60_000_000 })
          .rotate()
          .resize(1200, 1200, { fit: 'inside', withoutEnlargement: true })
          .webp({ quality: 78 })
          .toBuffer(),
      );
    } catch {
      throw new BadPhoto('One of the photos could not be read. Please use a JPG, PNG or WebP photo.');
    }
  }
  const names = [];
  for (const data of encoded) {
    const name = `${crypto.randomBytes(12).toString('hex')}.webp`;
    await fs.writeFile(path.join(dir, name), data);
    names.push(name);
  }
  return names;
}

export async function deletePhotos(dir, names) {
  await Promise.all(names.map((name) => fs.rm(path.join(dir, name), { force: true })));
}
