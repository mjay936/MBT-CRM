import { ALLOWED_UPLOAD_EXTENSIONS, MAX_UPLOAD_BYTES } from '@muse/shared';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validationError } from '../../lib/errors.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STORAGE_ROOT = path.resolve(__dirname, '../../../storage-data/demo');

export interface DetectedFileType {
  ext: string;
  mimeType: string;
}

/**
 * Rule 9.6: Validate real file type using magic bytes (not just filename extension).
 * Allows PDF, JPG, PNG, HEIC, CSV, XLSX, DOCX up to 25 MB.
 * Honest note: virus scanning is NOT connected yet (demo local storage only).
 */
export function validateAndDetectFile(originalName: string, buffer: Buffer): DetectedFileType {
  if (buffer.length === 0) {
    throw validationError('The uploaded file is empty.');
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw validationError('File exceeds the 25 MB limit.');
  }

  const extMatch = /\.([a-z0-9]{1,8})$/i.exec(originalName.trim());
  const ext = (extMatch?.[1] ?? '').toLowerCase();
  if (!(ALLOWED_UPLOAD_EXTENSIONS as readonly string[]).includes(ext)) {
    throw validationError(
      `Unsupported file type ".${ext || 'unknown'}". Allowed: PDF, JPG, PNG, HEIC, CSV, XLSX, DOCX.`
    );
  }

  // Reject executable headers regardless of extension
  if (buffer.length >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a) {
    throw validationError('Executable files are not allowed.');
  }
  if (buffer.length >= 4 && buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46) {
    throw validationError('Executable files are not allowed.');
  }

  // Check real signatures
  if (ext === 'pdf') {
    const head = buffer.subarray(0, 5).toString('ascii');
    if (head !== '%PDF-') {
      throw validationError('The file does not look like a real PDF document.');
    }
    return { ext: 'pdf', mimeType: 'application/pdf' };
  }
  if (ext === 'png') {
    const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (buffer.length < 8 || !buffer.subarray(0, 8).equals(pngSig)) {
      throw validationError('The file does not look like a real PNG image.');
    }
    return { ext: 'png', mimeType: 'image/png' };
  }
  if (ext === 'jpg' || ext === 'jpeg') {
    if (buffer.length < 3 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
      throw validationError('The file does not look like a real JPEG image.');
    }
    return { ext: ext === 'jpeg' ? 'jpg' : ext, mimeType: 'image/jpeg' };
  }
  if (ext === 'heic') {
    const ftyp = buffer.subarray(4, 8).toString('ascii');
    if (buffer.length < 12 || ftyp !== 'ftyp') {
      throw validationError('The file does not look like a real HEIC image.');
    }
    return { ext: 'heic', mimeType: 'image/heic' };
  }
  if (ext === 'xlsx' || ext === 'docx') {
    if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
      throw validationError(`The file does not look like a real ${ext.toUpperCase()} document.`);
    }
    return {
      ext,
      mimeType:
        ext === 'xlsx'
          ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    };
  }
  // CSV: verify UTF-8 text without null bytes
  if (buffer.includes(0x00)) {
    throw validationError('The file does not look like a plain CSV text file.');
  }
  return { ext: 'csv', mimeType: 'text/csv; charset=utf-8' };
}

export async function saveDemoObject(buffer: Buffer): Promise<{ storageKey: string; sha256: string; sizeBytes: number }> {
  await fs.mkdir(STORAGE_ROOT, { recursive: true });
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const storageKey = `${crypto.randomUUID()}.bin`;
  const target = path.resolve(STORAGE_ROOT, path.basename(storageKey));
  if (!target.startsWith(STORAGE_ROOT)) {
    throw validationError('Invalid storage path.');
  }
  await fs.writeFile(target, buffer);
  return { storageKey, sha256, sizeBytes: buffer.length };
}

export async function readDemoObject(storageKey: string): Promise<Buffer> {
  const safeName = path.basename(storageKey);
  const target = path.resolve(STORAGE_ROOT, safeName);
  if (!target.startsWith(STORAGE_ROOT)) {
    throw validationError('Invalid storage path.');
  }
  return fs.readFile(target);
}
