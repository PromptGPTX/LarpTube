const fs = require('node:fs');
const path = require('node:path');

const ALLOWED_IMAGE_EXTS = new Set([
  '.gif', '.png', '.jpg', '.jpeg', '.webp', '.bmp', '.avif', '.ico', '.tif', '.tiff', '.svg', '.apng'
]);

const BANNED_VIDEO_EXTS = new Set([
  '.mp4', '.webm', '.mov', '.avi', '.mkv', '.m4v', '.flv', '.wmv', '.3gp', '.3g2', '.ogv', '.ts', '.mts', '.mpg', '.mpeg', '.vob'
]);

const VIDEO_REJECT_MESSAGE = 'Video files are not allowed in comments. Only images & GIFs (.gif, .png, .jpg, .webp, .avif, .bmp, .svg, etc.) are permitted.';

function isAllowedImageFilename(filename = '') {
  const ext = path.extname(String(filename).toLowerCase());
  if (BANNED_VIDEO_EXTS.has(ext)) return false;
  return ALLOWED_IMAGE_EXTS.has(ext);
}

function isAllowedImageMime(mime = '') {
  const lower = String(mime).toLowerCase().trim();
  if (lower.startsWith('video/')) return false;
  return lower.startsWith('image/');
}

/**
 * Inspects file magic bytes to guarantee an uploaded image/GIF is NOT a disguised video container.
 */
function inspectImageMagicBytes(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(64);
    const bytesRead = fs.readSync(fd, buf, 0, 64, 0);
    if (bytesRead < 4) return { ok: false, reason: 'Empty or invalid file.' };

    // Reject WebM / MKV (EBML header: 1A 45 DF A3)
    if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
      return { ok: false, reason: VIDEO_REJECT_MESSAGE };
    }
    // Reject FLV (46 4C 56)
    if (buf.subarray(0, 3).toString('ascii') === 'FLV') {
      return { ok: false, reason: VIDEO_REJECT_MESSAGE };
    }
    // Reject AVI (RIFF....AVI )
    if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'AVI ') {
      return { ok: false, reason: VIDEO_REJECT_MESSAGE };
    }
    // Reject MP4 / MOV / M4V / 3GP ftyp brands (note: AVIF/HEIF also use ftyp so check major brand!)
    if (buf.subarray(4, 8).toString('ascii') === 'ftyp') {
      const brand = buf.subarray(8, 12).toString('ascii').toLowerCase();
      const imageBrands = new Set(['avif', 'avis', 'heic', 'heix', 'hevc', 'mif1', 'msf1']);
      if (!imageBrands.has(brand)) {
        return { ok: false, reason: VIDEO_REJECT_MESSAGE };
      }
    }
    // Reject Ogg / Ogv (OggS)
    if (buf.subarray(0, 4).toString('ascii') === 'OggS') {
      return { ok: false, reason: VIDEO_REJECT_MESSAGE };
    }

    // Verify recognizable image signatures
    const isGif = buf.subarray(0, 6).toString('ascii') === 'GIF87a' || buf.subarray(0, 6).toString('ascii') === 'GIF89a';
    const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isWebp = buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
    const isBmp = buf[0] === 0x42 && buf[1] === 0x4d;
    const isTiff = (buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0x00) ||
                   (buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0x00 && buf[3] === 0x2a);
    const isIco = buf[0] === 0x00 && buf[1] === 0x00 && (buf[2] === 0x01 || buf[2] === 0x02) && buf[3] === 0x00;
    const isAvif = buf.subarray(4, 8).toString('ascii') === 'ftyp';
    const textHead = buf.subarray(0, bytesRead).toString('utf8').trimStart().toLowerCase();
    const isSvg = textHead.startsWith('<svg') || (textHead.startsWith('<?xml') && textHead.includes('svg'));

    if (isGif || isPng || isJpeg || isWebp || isBmp || isTiff || isIco || isAvif || isSvg) {
      return { ok: true, kind: isGif ? 'gif' : 'image' };
    }
    return { ok: false, reason: 'Unsupported or corrupted image file. Only valid image and GIF files are allowed.' };
  } finally {
    fs.closeSync(fd);
  }
}

function validateImageUrl(rawUrl = '') {
  const url = String(rawUrl).trim();
  if (!url) return { ok: false, reason: 'Empty URL' };
  if (url.startsWith('/uploads/')) {
    const ext = path.extname(url.split('?')[0].toLowerCase());
    if (BANNED_VIDEO_EXTS.has(ext)) return { ok: false, reason: VIDEO_REJECT_MESSAGE };
    return { ok: true, url };
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, reason: 'Invalid image/GIF URL.' };
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return { ok: false, reason: 'Only http/https image URLs are allowed.' };
  }
  const ext = path.extname(parsed.pathname.toLowerCase());
  if (BANNED_VIDEO_EXTS.has(ext)) {
    return { ok: false, reason: VIDEO_REJECT_MESSAGE };
  }
  return { ok: true, url: parsed.toString() };
}

function imageFileFilter(_req, file, cb) {
  if (!isAllowedImageMime(file.mimetype) || !isAllowedImageFilename(file.originalname)) {
    const err = new Error(VIDEO_REJECT_MESSAGE);
    err.status = 400;
    return cb(err, false);
  }
  cb(null, true);
}

module.exports = {
  ALLOWED_IMAGE_EXTS,
  BANNED_VIDEO_EXTS,
  VIDEO_REJECT_MESSAGE,
  isAllowedImageFilename,
  isAllowedImageMime,
  inspectImageMagicBytes,
  validateImageUrl,
  imageFileFilter
};
