// Capture date and size for the app's own JPEGs, as an Exif APP1 segment. No dependencies.
// Layout: Exif 2.32 (CIPA DC-X008-2019), big endian like the files iOS writes itself.

const pad = (n) => String(n).padStart(2, '0');

// Tag values as [type, count, bytes].
const long = (v) => [4, 1, [v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]];
const short = (v) => [3, 1, [(v >>> 8) & 255, v & 255]];
const ratio = (a, b) => [5, 1, [...long(a)[2], ...long(b)[2]]];
const bytes = (a) => [7, a.length, a];
const codes = (s) => Array.from(s, (c) => c.charCodeAt(0));
const ascii = (s) => [2, s.length + 1, [...codes(s), 0]];

/** One IFD that starts `at` bytes into the TIFF block: the tag table, then the values longer than 4 bytes. */
function ifd(at, tags) {
  const table = [tags.length >> 8, tags.length & 255];
  const values = [];
  const base = at + 2 + tags.length * 12 + 4;
  for (const [tag, [type, count, data]] of tags) {
    table.push(tag >> 8, tag & 255, 0, type, ...long(count)[2]);
    if (data.length > 4) {
      table.push(...long(base + values.length)[2]);
      values.push(...data);
      if (values.length & 1) values.push(0); // values start on even offsets
    } else {
      table.push(...data, ...[0, 0, 0, 0].slice(data.length));
    }
  }
  return [...table, 0, 0, 0, 0, ...values]; // 0 = no further IFD
}

/**
 * A complete APP1 segment (marker included).
 * @param {{created: number, offsetMinutes?: number, w: number, h: number, software?: string,
 *   orientation?: number, colorSpace?: number, scene?: number}} o
 *   created: capture time in ms since 1970; offsetMinutes: local time minus UTC (default: this device, at that moment);
 *   colorSpace: 1 sRGB, 0xffff anything else; scene: 0 standard, 2 portrait, 3 night
 */
export function exifSegment({ created, offsetMinutes, w, h, software = '', orientation = 1, colorSpace = 1, scene = 0 }) {
  if (!(created >= 0 && created < 253370764800000)) throw new RangeError('exif: bad capture time'); // 1970 to 9998
  const off = Math.round(offsetMinutes ?? -new Date(created).getTimezoneOffset());
  if (!(Math.abs(off) < 1440)) throw new RangeError('exif: bad time zone');
  if (!(w > 0 && h > 0 && w <= 65535 && h <= 65535)) throw new RangeError('exif: bad size');

  const local = new Date(created + off * 60000).toISOString(); // its UTC fields now read as local time
  const date = ascii(local.slice(0, 10).replace(/-/g, ':') + ' ' + local.slice(11, 19));
  const sub = ascii(local.slice(20, 23));
  const zone = ascii((off < 0 ? '-' : '+') + pad(Math.trunc(Math.abs(off) / 60)) + ':' + pad(Math.abs(off) % 60));
  const name = String(software).replace(/[^\x20-\x7e]/g, '?').slice(0, 63);

  const main = (exifAt) =>
    ifd(8, [
      [0x0112, short(orientation)],
      [0x011a, ratio(72, 1)], // XResolution: 72 dpi stands for "unknown"
      [0x011b, ratio(72, 1)],
      [0x0128, short(2)],
      ...(name ? [[0x0131, ascii(name)]] : []), // Software
      [0x0132, date], // DateTime
      [0x0213, short(1)], // YCbCrPositioning
      [0x8769, long(exifAt)],
    ]);
  const exifAt = 8 + main(0).length;
  const tiff = [
    ...[0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8],
    ...main(exifAt),
    ...ifd(exifAt, [
      [0x9000, bytes(codes('0232'))], // ExifVersion
      [0x9003, date], // DateTimeOriginal
      [0x9004, date], // DateTimeDigitized
      [0x9010, zone], // OffsetTime, OffsetTimeOriginal, OffsetTimeDigitized
      [0x9011, zone],
      [0x9012, zone],
      [0x9101, bytes([1, 2, 3, 0])], // ComponentsConfiguration: YCbCr
      [0x9290, sub], // SubSecTime, SubSecTimeOriginal, SubSecTimeDigitized
      [0x9291, sub],
      [0x9292, sub],
      [0xa000, bytes(codes('0100'))], // FlashpixVersion
      [0xa001, short(colorSpace)],
      [0xa002, long(w)],
      [0xa003, long(h)],
      [0xa406, short(scene)], // SceneCaptureType
    ]),
  ];
  const len = 2 + 6 + tiff.length;
  return Uint8Array.from([0xff, 0xe1, len >> 8, len & 255, ...codes('Exif'), 0, 0, ...tiff]);
}

// Make, Model, ExposureTime, GPS, DateTimeOriginal, DateTimeDigitized, MakerNote: written by a camera, or by us.
const CAPTURE = new Set([0x010f, 0x0110, 0x829a, 0x8825, 0x9003, 0x9004, 0x927c]);

/** Read the TIFF block of an Exif segment. capture: it knows when or with what the picture was taken. */
function readTiff(v) {
  const r = { capture: false, orientation: 1, colorSpace: 0 };
  try {
    const le = v.getUint16(0) === 0x4949;
    const walk = (at, top) => {
      const n = v.getUint16(at, le);
      for (let i = 0; i < n; i++) {
        const p = at + 2 + i * 12;
        const tag = v.getUint16(p, le);
        if (CAPTURE.has(tag)) r.capture = true;
        else if (tag === 0x0112) r.orientation = v.getUint16(p + 8, le);
        else if (tag === 0xa001) r.colorSpace = v.getUint16(p + 8, le);
        else if (tag === 0x8769 && top) walk(v.getUint32(p + 8, le), false);
      }
    };
    walk(v.getUint32(4, le), true);
  } catch {
    /* damaged block: what could be read so far counts */
  }
  if (!(r.orientation >= 1 && r.orientation <= 8)) r.orientation = 1;
  return r;
}

const bad = (why) => new TypeError('exif: ' + why);

/**
 * Walk the marker segments up to the image data.
 * @returns {{need: number} | {at: number, end: number, w: number, h: number, old: object | null, wide: boolean}}
 *   need: more bytes are required; at..end: what the new segment replaces (empty when there is no Exif yet);
 *   wide: there is a colour profile and it is not sRGB
 */
function scan(b) {
  if (b.length < 4) throw bad('not a JPEG');
  if (b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) throw bad('not a JPEG');
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const r = { at: 2, end: 2, w: 0, h: 0, old: null, wide: false };
  const is = (p, id) => codes(id).every((c, i) => b[p + 4 + i] === c);
  for (let p = 2, lead = true; ; ) {
    if (p + 4 > b.length) return { need: p + 4 };
    if (b[p] !== 0xff) throw bad('damaged JPEG');
    const m = b[p + 1];
    if (m === 0xff) {
      p++; // fill byte
      continue;
    }
    if (m === 0xda) break; // the image data starts here
    const next = p + 2 + v.getUint16(p + 2);
    if (m < 0xc0 || (m >= 0xd0 && m <= 0xd9) || next < p + 4) throw bad('damaged JPEG');
    if (next > b.length) return { need: next + 4 };
    if (m === 0xe0 && lead && (is(p, 'JFIF\0') || is(p, 'JFXX\0'))) {
      r.at = r.end = next; // JFIF wants to stay first, Exif follows it
    } else {
      lead = false;
      if (m === 0xe1 && !r.old && is(p, 'Exif\0\0')) {
        r.old = readTiff(new DataView(b.buffer, b.byteOffset + p + 10, Math.max(0, next - p - 10)));
        r.at = p;
        r.end = next;
      }
      if (m === 0xe2 && is(p, 'ICC_PROFILE\0') && b[p + 16] === 1) {
        // The first part of a profile holds its name: "sRGB", "sRGB IEC61966-2.1", "Display P3",
        // "Display P3 Gamut with sRGB Transfer" (some in UTF-16).
        const text = String.fromCharCode(...b.subarray(p, Math.min(next, p + 4096))).replace(/\0/g, '');
        r.wide = (/sRGB|P3/.exec(text) || [])[0] !== 'sRGB';
      }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        r.h = v.getUint16(p + 5);
        r.w = v.getUint16(p + 7);
      }
    }
    p = next;
  }
  if (!r.w || !r.h) throw bad('damaged JPEG');
  return r;
}

/** Read a JPEG up to its image data, starting with n bytes. */
async function open(blob, n) {
  for (;;) {
    const b = new Uint8Array(await (n < blob.size ? blob.slice(0, n) : blob).arrayBuffer());
    const r = scan(b);
    if (!r.need) return { b, r };
    if (r.need > blob.size) throw bad('truncated JPEG');
    n = Math.min(blob.size, r.need + 4096);
  }
}

/** Width and height as the file itself has them; null when it cannot be read. A PNG is understood as well, see file.js. */
export async function jpegSize(blob) {
  try {
    const v = new DataView(await blob.slice(0, 24).arrayBuffer());
    if (v.getUint32(0) === 0x89504e47 && v.getUint32(12) === 0x49484452) return { w: v.getUint32(16), h: v.getUint32(20) }; // PNG, IHDR
    const { r } = await open(blob, Math.min(blob.size, 4096));
    return { w: r.w, h: r.h };
  } catch {
    return null;
  }
}

/**
 * The same JPEG with its capture date. The image data stays byte for byte as it was.
 * A file that already carries capture data (a real camera, or an earlier call) is returned as it is. A block without any,
 * as Safari's encoder writes it, is replaced; its orientation and colour space are kept. Size comes from the file itself.
 * Rejects when the blob is not a whole JPEG: keep the original then.
 *
 * The result is one solid piece of memory, because WebKit writes a Blob made of slices to IndexedDB wrongly: it stores
 * the whole source of every slice (BlobRegistryImpl::populateBlobsForFileWriting drops offset and length).
 * With `parts` nothing is copied: only for a Blob that goes straight to the share sheet, never for one that is stored.
 * @param {Blob} blob
 * @param {{created: number, offsetMinutes?: number, software?: string, scene?: number}} meta see exifSegment()
 * @param {{parts?: boolean}} o
 * @returns {Promise<Blob>}
 */
export async function withExif(blob, meta, { parts = false } = {}) {
  const { b, r } = await open(blob, parts ? Math.min(blob.size, 4096) : blob.size);
  if (r.old && r.old.capture) return blob;
  const seg = exifSegment({
    ...meta,
    w: r.w,
    h: r.h,
    orientation: r.old ? r.old.orientation : 1,
    colorSpace: (r.old && r.old.colorSpace) || (r.wide ? 0xffff : 1),
  });
  const list = parts ? [blob.slice(0, r.at), seg, blob.slice(r.end)] : [b.subarray(0, r.at), seg, b.subarray(r.end)];
  return new Blob(list, { type: 'image/jpeg' });
}
