// The finished picture as a file. Both workers that make photos use it: the one here and the one in src/subject/.

import { jpegSize, withExif } from './exif.js';

const THUMB = 360;

/** The JPEG file, with its capture date. */
export async function jpeg(canvas, w, h, quality, meta) {
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
  // iOS can hand out a 1x1 picture without an error, so the file has to be as large as it should be, in pixels and in bytes.
  // Some phones answer with a PNG until the app is opened again (WebKit bug 335617): as large as it should be, it is a good photo.
  const size = blob && (await jpegSize(blob));
  const whole = size ? size.w === w && size.h === h : blob && blob.type === 'image/jpeg';
  if (!whole || blob.size < 100 + (w * h) / 2000) throw new Error('Could not encode image');
  if (!meta) return blob;
  try {
    return await withExif(blob, meta);
  } catch {
    return blob; // a photo without its date is better than none
  }
}

/** The picture in thumbnail size. */
export function small(canvas, w, h) {
  const k = Math.min(1, THUMB / Math.max(w, h));
  const c = new OffscreenCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
  const ctx = c.getContext('2d', { alpha: false });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, 0, 0, c.width, c.height);
  return c;
}
