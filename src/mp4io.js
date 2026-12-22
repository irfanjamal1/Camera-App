// Reads our own recordings (fragmented or progressive MP4 / MOV) and writes a progressive MP4 with the moov box first.
// Sample data is never copied: the result is a Blob made of a new header plus the media data as it is.
//   wrapMp4   puts the header in front of a finished Blob. Safe to store.
//   writeMp4  picks samples out of other Blobs (slices). Not safe to store on iPhone as it is, see wrapMp4.
// No dependencies.

const HEAD = 16384; // one read normally covers a moof and the header of the mdat that follows it
const SINCE_1904 = 2082844800; // MP4 dates count seconds from 1904, Date counts from 1970

const rd = async (blob, a, b) => new Uint8Array(await blob.slice(a, b).arrayBuffer()); // not blob.stream(): unreliable in WebKit
const view = (u) => new DataView(u.buffer, u.byteOffset, u.byteLength);
const fourcc = (u, p) => String.fromCharCode(u[p], u[p + 1], u[p + 2], u[p + 3]);
const u64 = (d, p) => d.getUint32(p) * 4294967296 + d.getUint32(p + 4);
const i64 = (d, p) => d.getInt32(p) * 4294967296 + d.getUint32(p + 4);

/** Child boxes of u[p, end). A box that claims more than its parent has is cut to fit. */
function* boxes(u, p, end) {
  const d = view(u);
  while (p + 8 <= end) {
    let size = d.getUint32(p);
    let hdr = 8;
    if (size === 1 && p + 16 <= end) {
      size = u64(d, p + 8);
      hdr = 16;
    } else if (size === 0) size = end - p;
    if (size < hdr) return;
    yield { type: fourcc(u, p + 4), p, start: p + hdr, end: Math.min(end, p + size) };
    p += size;
  }
}
const child = (u, b, type) => {
  for (const c of boxes(u, b.start, b.end)) if (c.type === type) return c;
  return null;
};

const hex2 = (n) => n.toString(16).padStart(2, '0');
function hevcString(tag, c) {
  const space = ['', 'A', 'B', 'C'][c[1] >> 6];
  let compat = view(c).getUint32(2);
  let rev = 0;
  for (let i = 0; i < 32; i++, compat >>>= 1) rev = ((rev << 1) | (compat & 1)) >>> 0;
  let s = `${tag}.${space}${c[1] & 31}.${rev.toString(16)}.${c[1] & 32 ? 'H' : 'L'}${c[12]}`;
  let n = 6;
  while (n > 0 && c[5 + n] === 0) n--;
  for (let i = 0; i < n; i++) s += '.' + c[6 + i].toString(16);
  return s;
}

function parseSampleEntry(u, stsd, t) {
  const d = view(u);
  if (d.getUint32(stsd.start + 4) < 1) return;
  const e = boxes(u, stsd.start + 8, stsd.end).next().value;
  if (!e) return;
  t.format = e.type;
  t.entry = u.slice(e.p, e.end); // copied verbatim for a track that is passed through
  if (t.type === 'video') {
    t.width = d.getUint16(e.start + 24);
    t.height = d.getUint16(e.start + 26);
    for (const c of boxes(u, e.start + 78, e.end)) {
      if (c.type === 'avcC') {
        t.description = u.slice(c.start, c.end);
        t.codec = 'avc1.' + hex2(u[c.start + 1]) + hex2(u[c.start + 2]) + hex2(u[c.start + 3]);
        t.nalLen = (u[c.start + 4] & 3) + 1;
      } else if (c.type === 'hvcC') {
        t.description = u.slice(c.start, c.end);
        t.codec = hevcString(e.type === 'hev1' ? 'hev1' : 'hvc1', t.description);
        t.nalLen = (u[c.start + 21] & 3) + 1;
      } else if (c.type === 'colr') t.colr = u.slice(c.p, c.end);
    }
  } else {
    t.channels = d.getUint16(e.start + 16);
    t.sampleRate = d.getUint32(e.start + 24) >>> 16;
  }
}

function parseTrak(u, trak, movie) {
  const d = view(u);
  const t = { id: 0, type: '', timescale: 1, matrix: null, mediaTime: 0, delay: 0, n: 0, off: [], size: [], dts: [], cts: [], dur: [], key: [], end: 0 };
  const tkhd = child(u, trak, 'tkhd');
  if (tkhd) {
    const v1 = u[tkhd.start] === 1;
    t.id = d.getUint32(tkhd.start + (v1 ? 20 : 12));
    const m = tkhd.start + (v1 ? 52 : 40);
    t.matrix = u.slice(m, m + 36); // rotation / mirroring, kept as it is
    t.tkWidth = d.getUint32(m + 36) / 65536;
    t.tkHeight = d.getUint32(m + 40) / 65536;
  }
  const edts = child(u, trak, 'edts');
  const elst = edts && child(u, edts, 'elst');
  if (elst) {
    t.hasEdit = true;
    const v1 = u[elst.start] === 1;
    const n = d.getUint32(elst.start + 4);
    for (let i = 0, p = elst.start + 8; i < n && p + (v1 ? 20 : 12) <= elst.end; i++, p += v1 ? 20 : 12) {
      const seg = v1 ? u64(d, p) : d.getUint32(p);
      const mt = v1 ? i64(d, p + 8) : d.getInt32(p + 4);
      if (mt === -1) t.delay += seg / movie.timescale; // empty edit: the track starts later
      else {
        t.mediaTime = mt; // e.g. AAC priming
        break;
      }
    }
  }
  const mdia = child(u, trak, 'mdia');
  if (!mdia) return null;
  const mdhd = child(u, mdia, 'mdhd');
  const hdlr = child(u, mdia, 'hdlr');
  if (!mdhd || !hdlr) return null;
  const v1 = u[mdhd.start] === 1;
  t.timescale = d.getUint32(mdhd.start + (v1 ? 20 : 12)) || 1;
  t.language = d.getUint16(mdhd.start + (v1 ? 32 : 20));
  const h = fourcc(u, hdlr.start + 8);
  t.type = h === 'vide' ? 'video' : h === 'soun' ? 'audio' : h;
  const minf = child(u, mdia, 'minf');
  const stbl = minf && child(u, minf, 'stbl');
  if (!stbl) return null;
  const b = {};
  for (const c of boxes(u, stbl.start, stbl.end)) b[c.type] = c;
  if (b.stsd && (t.type === 'video' || t.type === 'audio')) parseSampleEntry(u, b.stsd, t);
  if (b.sgpd && fourcc(u, b.sgpd.start + 4) === 'roll') t.roll = true;
  if (b.stsz && d.getUint32(b.stsz.start + 8)) readTables(u, d, b, t, movie.fileSize);
  return t;
}

/** Entry count of a table, never more than the box can hold: damaged files must not send us into endless loops. */
const count = (d, b, at, per) => Math.min(d.getUint32(b.start + at), Math.floor((b.end - b.start - at - 4) / per));

function readTables(u, d, b, t, fileSize) {
  if (!b.stts || !b.stsc || !(b.stco || b.co64)) throw new Error('damaged MP4: sample tables are missing');
  const same = d.getUint32(b.stsz.start + 4);
  const n = same ? Math.min(d.getUint32(b.stsz.start + 8), Math.floor(fileSize / same)) : count(d, b.stsz, 8, 4);
  let dts = 0;
  let p = b.stts.start + 8;
  for (let e = count(d, b.stts, 4, 8); e > 0 && t.dts.length < n; e--, p += 8) {
    const c = d.getUint32(p);
    const du = d.getInt32(p + 4);
    for (let i = 0; i < c && t.dts.length < n; i++, dts += du) {
      t.dts.push(dts);
      t.dur.push(du);
    }
  }
  while (t.dts.length < n) (t.dts.push(dts), t.dur.push(0));
  if (b.ctts) {
    p = b.ctts.start + 8;
    for (let e = count(d, b.ctts, 4, 8); e > 0; e--, p += 8)
      for (let i = d.getUint32(p); i > 0 && t.cts.length < n; i--) t.cts.push(d.getInt32(p + 4));
  }
  while (t.cts.length < n) t.cts.push(0);
  t.key = new Array(n).fill(b.stss ? 0 : 1);
  if (b.stss) for (let i = count(d, b.stss, 4, 4), q = b.stss.start + 8; i > 0; i--, q += 4) if (d.getUint32(q) <= n) t.key[d.getUint32(q) - 1] = 1;
  const co = b.stco || b.co64;
  const chunks = count(d, co, 4, b.stco ? 4 : 8);
  const runs = count(d, b.stsc, 4, 12);
  let s = 0;
  for (let c = 0, r = 0; c < chunks && s < n; c++) {
    while (r + 1 < runs && d.getUint32(b.stsc.start + 8 + (r + 1) * 12) <= c + 1) r++;
    let off = b.stco ? d.getUint32(co.start + 8 + c * 4) : u64(d, co.start + 8 + c * 8);
    for (let k = d.getUint32(b.stsc.start + 12 + r * 12); k > 0 && s < n; k--, s++) {
      const sz = same || d.getUint32(b.stsz.start + 12 + s * 4);
      t.off.push(off);
      t.size.push(sz);
      off += sz;
    }
  }
  // Samples that are not in the file (cut off, or tables that disagree) are left out, from the first missing one.
  let good = 0;
  while (good < t.off.length && t.off[good] + t.size[good] <= fileSize) good++;
  for (const k of ['off', 'size', 'dts', 'cts', 'dur', 'key']) t[k].length = good;
  t.n = good;
  t.end = good ? t.dts[good - 1] + t.dur[good - 1] : 0;
}

function parseMoof(u, moof, moofPos, movie) {
  const d = view(u);
  let implicit = moofPos;
  for (const traf of boxes(u, moof.start, moof.end)) {
    if (traf.type !== 'traf') continue;
    const tf = child(u, traf, 'tfhd');
    if (!tf) continue;
    const fl = d.getUint32(tf.start) & 0xffffff;
    const t = movie.byId.get(d.getUint32(tf.start + 4));
    const ex = (t && movie.trex.get(t.id)) || { dur: 0, size: 0, flags: 0 };
    let p = tf.start + 8;
    let base = fl & 0x20000 ? moofPos : implicit;
    if (fl & 1) ((base = u64(d, p)), (p += 8));
    if (fl & 2) p += 4;
    const defDur = fl & 8 ? d.getUint32((p += 4) - 4) : ex.dur;
    const defSize = fl & 16 ? d.getUint32((p += 4) - 4) : ex.size;
    const defFlags = fl & 32 ? d.getUint32((p += 4) - 4) : ex.flags;
    const tfdt = child(u, traf, 'tfdt');
    // The decode time of the fragment wins over the sum of the durations before it (WebKit writes zero-length last frames).
    let dts = tfdt ? (u[tfdt.start] === 1 ? u64(d, tfdt.start + 4) : d.getUint32(tfdt.start + 4)) : t ? t.end : 0;
    if (t && t.n && Math.abs(dts - t.end) > 600 * t.timescale) dts = t.end; // damaged: a recording does not jump by ten minutes
    let off = base;
    for (const run of boxes(u, traf.start, traf.end)) {
      if (t && run.type === 'sbgp' && fourcc(u, run.start + 4) === 'roll') t.roll = true;
      if (run.type !== 'trun') continue;
      const rf = d.getUint32(run.start) & 0xffffff;
      p = run.start + 8;
      if (rf & 1) ((off = base + d.getInt32(p)), (p += 4));
      let first = -1;
      if (rf & 4) ((first = d.getUint32(p)), (p += 4));
      const per = 4 * [0x100, 0x200, 0x400, 0x800].filter((k) => rf & k).length;
      const samples = Math.min(d.getUint32(run.start + 4), Math.floor(per ? (run.end - p) / per : movie.fileSize / Math.max(1, defSize)));
      for (let i = 0; i < samples; i++) {
        let du = defDur;
        let sz = defSize;
        let sf = i === 0 && first >= 0 ? first : defFlags;
        let ct = 0;
        if (rf & 0x100) ((du = d.getInt32(p)), (p += 4)); // signed: WebKit bug 328645 writes -1 as 0xFFFFFFFF
        if (rf & 0x200) ((sz = d.getUint32(p)), (p += 4));
        if (rf & 0x400) ((sf = d.getUint32(p)), (p += 4));
        if (rf & 0x800) ((ct = d.getInt32(p)), (p += 4));
        if (t && off + sz <= movie.fileSize && sz > 0) {
          t.off.push(off);
          t.size.push(sz);
          t.dts.push(dts);
          t.cts.push(ct);
          t.dur.push(du);
          t.key.push(sf & 0x10000 ? 0 : 1);
          t.n++;
        } else if (t) movie.dropped++;
        off += sz;
        dts += du;
      }
    }
    implicit = off;
    if (t) t.end = dts;
  }
}

/**
 * @param {Blob} blob  @param {{alive?: () => void}} o  alive() is called after every read (a sign of progress for time limits)
 * @returns {{video: object|null, audio: object|null, tracks: object[], fragmented: boolean, created: number, reads: number}}
 */
export async function readMp4(blob, { alive = null } = {}) {
  const movie = { timescale: 600, created: 0, byId: new Map(), trex: new Map(), tracks: [], fragmented: false, fileSize: blob.size, dropped: 0, reads: 0, blob };
  let pos = 0;
  let buf = null;
  let bufPos = 0;
  while (pos + 8 <= blob.size) {
    if (!buf || pos + 16 > bufPos + buf.length) {
      if (buf && bufPos + buf.length >= blob.size && pos + 8 > bufPos + buf.length) break;
      buf = await rd(blob, pos, Math.min(blob.size, pos + HEAD));
      bufPos = pos;
      movie.reads++;
      if (alive) alive();
    }
    const d = view(buf);
    const o = pos - bufPos;
    let size = d.getUint32(o);
    let hdr = 8;
    const type = fourcc(buf, o + 4);
    if (size === 1 && o + 16 <= buf.length) ((size = u64(d, o + 8)), (hdr = 16));
    else if (size === 0) size = blob.size - pos;
    if (size < hdr) break;
    if (type === 'moov' || type === 'moof') {
      const end = pos + size;
      if (end > blob.size) break; // the file was cut off here, so what this box describes is missing too
      if (end > bufPos + buf.length) {
        buf = await rd(blob, pos, Math.min(blob.size, end + 64));
        bufPos = pos;
        movie.reads++;
      }
      const q = pos - bufPos;
      const b = { start: q + hdr, end: end - bufPos };
      if (type === 'moof') parseMoof(buf, b, pos, movie);
      else {
        const mvhd = child(buf, b, 'mvhd');
        if (mvhd) {
          const m = view(buf);
          const v1 = buf[mvhd.start] === 1;
          movie.timescale = m.getUint32(mvhd.start + (v1 ? 20 : 12)) || 600;
          const made = v1 ? u64(m, mvhd.start + 4) : m.getUint32(mvhd.start + 4);
          movie.created = made > SINCE_1904 ? (made - SINCE_1904) * 1000 : 0; // milliseconds, as in Date
        }
        for (const c of boxes(buf, b.start, b.end)) {
          if (c.type === 'trak') {
            const t = parseTrak(buf, c, movie);
            if (t) (movie.tracks.push(t), movie.byId.set(t.id, t));
          } else if (c.type === 'mvex') {
            movie.fragmented = true;
            for (const x of boxes(buf, c.start, c.end))
              if (x.type === 'trex') {
                const v = view(buf);
                movie.trex.set(v.getUint32(x.start + 4), { dur: v.getUint32(x.start + 12), size: v.getUint32(x.start + 16), flags: v.getUint32(x.start + 20) });
              }
          }
        }
      }
    }
    pos += size;
    // Up to here everything can be played, also when the file was cut off later (rescue.js).
    if (type === 'mdat' && pos <= blob.size && movie.tracks.length) {
      movie.whole = { end: pos, seconds: Math.max(...movie.tracks.map((t) => (t.n ? (t.end - t.dts[0]) / t.timescale : 0))) };
    }
  }
  movie.video = movie.tracks.find((t) => t.type === 'video' && t.description) || null;
  movie.audio = movie.tracks.find((t) => t.type === 'audio' && t.entry && t.n) || null;
  return movie;
}

/** Presentation time of sample i in seconds, edit list applied. */
export const ptsOf = (t, i) => (t.dts[i] + t.cts[i] - t.mediaTime) / t.timescale + t.delay;

// ------------------------------------------------------------------------------------------- writer

const cat = (parts) => {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  n = 0;
  for (const p of parts) (out.set(p, n), (n += p.length));
  return out;
};
const beList = (v) => {
  const a = new Uint8Array(v.length * 4);
  const d = new DataView(a.buffer);
  for (let i = 0; i < v.length; i++) d.setUint32(i * 4, v[i]); // negative numbers wrap as two's complement
  return a;
};
const be = (...v) => beList(v); // short lists only: JavaScriptCore limits a call to 65536 arguments
const be16 = (...v) => {
  const a = new Uint8Array(v.length * 2);
  const d = new DataView(a.buffer);
  v.forEach((x, i) => d.setUint16(i * 2, x));
  return a;
};
const str = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const box = (type, ...parts) => {
  const b = cat(parts);
  return cat([be(b.length + 8), str(type), b]);
};
/** Run-length coded table: rows of [count, value]. */
const rle = (vals) => {
  const rows = [];
  for (const v of vals) {
    if (rows.length && rows[rows.length - 1][1] === v) rows[rows.length - 1][0]++;
    else rows.push([1, v]);
  }
  return cat([be(rows.length), beList(rows.flat())]);
};
const NONE = new Uint8Array(0);
const IDENTITY = be(65536, 0, 0, 0, 65536, 0, 0, 0, 0x40000000);

export function videoEntry({ codec, width, height, description, colr }) {
  const avc = codec.startsWith('avc');
  return box(
    avc ? 'avc1' : 'hvc1',
    be(0, 1, 0, 0, 0, 0),
    be16(width, height),
    be(0x480000, 0x480000, 0),
    be16(1),
    new Uint8Array(32),
    be16(24, 0xffff),
    box(avc ? 'avcC' : 'hvcC', description),
    colr || NONE,
  );
}
export const colrNclx = (p, t, m, full) => box('colr', str('nclx'), be16(p, t, m), Uint8Array.of(full ? 128 : 0));

/**
 * ftyp, moov and the start of mdat. Every track brings `chunks`: runs of samples i..j-1 that lie together, at `off` in the media data.
 * @param {number} payload  bytes of media data that will follow
 * @param {number} created  milliseconds, as in Date (0: unknown). Photos sorts a saved video by it.
 */
function header(tracks, payload, created) {
  const MTS = 90000;
  const big = payload > 4e9;
  const made = created ? Math.floor(created / 1000) + SINCE_1904 : 0;
  for (const t of tracks) t.total = t.dur.reduce((a, b) => a + b, 0);
  const build = (base) => {
    const traks = tracks.map((t, k) => {
      const vid = t.type === 'video';
      const media = t.mediaTime || 0; // ticks to skip at the start (AAC priming)
      const lead = Math.round(((t.lead || 0) / t.timescale) * MTS); // the track starts this much later
      const play = Math.round(((t.play || t.total - media) / t.timescale) * MTS); // shown length
      const n = t.size.length;
      const stsc = [];
      t.chunks.forEach((c, i) => {
        if (!stsc.length || stsc[stsc.length - 1][1] !== c.j - c.i) stsc.push([i + 1, c.j - c.i, 1]);
      });
      const keys = [];
      if (t.key) t.key.forEach((v, i) => v && keys.push(i + 1));
      return box(
        'trak',
        box('tkhd', be(3, made, made, k + 1, 0, lead + play, 0, 0), be16(0, vid ? 0 : 1, vid ? 0 : 256, 0), t.matrix || IDENTITY, be(vid ? t.width * 65536 : 0, vid ? t.height * 65536 : 0)),
        media || lead || t.edit ? box('edts', box('elst', be(0, lead ? 2 : 1), lead ? be(lead, -1, 65536) : NONE, be(play, media, 65536))) : NONE,
        box(
          'mdia',
          box('mdhd', be(0, made, made, t.timescale, t.total), be16(t.language || 0x55c4, 0)),
          box('hdlr', be(0, 0), str(vid ? 'vide' : 'soun'), be(0, 0, 0), str((vid ? 'Video' : 'Sound') + '\0')),
          box(
            'minf',
            vid ? box('vmhd', be(1, 0, 0)) : box('smhd', be(0, 0)),
            box('dinf', box('dref', be(0, 1), box('url ', be(1)))),
            box(
              'stbl',
              box('stsd', be(0, 1), t.entry),
              box('stts', be(0), rle(t.dur)),
              t.cts && t.cts.some((v) => v) ? box('ctts', be(0x1000000), rle(t.cts)) : NONE,
              t.key && keys.length < n ? box('stss', be(0, keys.length), beList(keys)) : NONE,
              box('stsc', be(0, stsc.length), beList(stsc.flat())),
              box('stsz', be(0, 0, n), beList(t.size)),
              big
                ? box('co64', be(0, t.chunks.length), beList(t.chunks.flatMap((c) => [Math.floor((base + c.off) / 4294967296), (base + c.off) % 4294967296])))
                : box('stco', be(0, t.chunks.length), beList(t.chunks.map((c) => base + c.off))),
              // Without this group AVFoundation cuts another 2112 samples (44 ms) off an AAC track, on top of the edit list.
              t.roll ? cat([box('sgpd', be(0x1000000), str('roll'), be(2, 1), be16(65535)), box('sbgp', be(0), str('roll'), be(1, n, 1))]) : NONE,
            ),
          ),
        ),
      );
    });
    const total = Math.max(...tracks.map((t) => ((t.play || t.total - (t.mediaTime || 0)) + (t.lead || 0)) / t.timescale));
    return cat([
      box('ftyp', str('isom'), be(512), str('isomiso2avc1mp41')),
      box('moov', box('mvhd', be(0, made, made, MTS, Math.round(total * MTS), 65536), be16(256, 0), be(0, 0), IDENTITY, be(0, 0, 0, 0, 0, 0, tracks.length + 1)), ...traks),
      big ? cat([be(1), str('mdat'), be(Math.floor((payload + 16) / 4294967296), (payload + 16) % 4294967296)]) : cat([be(payload + 8), str('mdat')]),
    ]);
  };
  return build(build(0).length);
}

/**
 * @param {Array<{type: 'video'|'audio', timescale: number, entry: Uint8Array, matrix?: Uint8Array, width?: number, height?: number,
 *   language?: number, mediaTime?: number, size: number[], dur: number[], cts?: number[], key?: number[],
 *   part: (i: number, j: number) => BlobPart[]}>} tracks  part(i, j) returns the data of samples i..j-1
 * @param {{created?: number}} o
 */
export function writeMp4(tracks, { created = 0 } = {}) {
  tracks = tracks.filter((t) => t.size.length);
  // Interleave in chunks of about one second.
  const chunks = [];
  for (const t of tracks) {
    t.chunks = [];
    for (let i = 0, at = 0; i < t.size.length; ) {
      const c = { t, i, at: at / t.timescale, bytes: 0, off: 0 };
      const stop = at + t.timescale;
      while (i < t.size.length && at < stop && c.bytes < 8e6) ((c.bytes += t.size[i]), (at += t.dur[i]), i++);
      c.j = i;
      chunks.push(c);
      t.chunks.push(c);
    }
  }
  chunks.sort((a, b) => a.at - b.at || (a.t.type === 'video' ? -1 : 1));
  let payload = 0;
  for (const c of chunks) ((c.off = payload), (payload += c.bytes));
  return new Blob([header(tracks, payload, created), ...chunks.flatMap((c) => c.t.part(c.i, c.j))], { type: 'video/mp4' });
}

/**
 * A new header in front of media data that stays where it is: `body` is a finished Blob and `off` of each track says where in it
 * the samples lie. Anything else in there (the boxes of the old file) just lies unused inside mdat.
 * Nothing is copied, and nothing is sliced: WebKit's IndexedDB stores the whole source of a slice in its place
 * (BlobRegistryImpl::populateBlobsForFileWriting), so a file made of slices would come back broken after a restart.
 */
export function wrapMp4(tracks, body, { created = 0 } = {}) {
  tracks = tracks.filter((t) => t.size.length);
  for (const t of tracks) {
    t.chunks = [];
    let c = null;
    for (let i = 0, at = 0; i < t.size.length; i++) {
      // Samples lying side by side form a chunk, up to about a second.
      if (!c || t.off[i] !== c.off + c.bytes || at - c.at >= t.timescale) t.chunks.push((c = { i, at, off: t.off[i], bytes: 0 }));
      c.bytes += t.size[i];
      c.j = i + 1;
      at += t.dur[i];
    }
  }
  return new Blob([header(tracks, body.size, created), body], { type: 'video/mp4' });
}

/** Sample ranges of a source track as slices of the source Blob; neighbours are merged. */
export const slicer = (blob, t, map = null) => (i, j) => {
  const out = [];
  let a = -1;
  let b = -1;
  for (let k = i; k < j; k++) {
    const s = map ? map[k] : k;
    if (t.off[s] === b) b += t.size[s];
    else {
      if (b > a) out.push(blob.slice(a, b));
      a = t.off[s];
      b = a + t.size[s];
    }
  }
  if (b > a) out.push(blob.slice(a, b));
  return out;
};

/** The audio track exactly as recorded: same bytes, same sample entry, same start trim. */
export function passthroughAudio(blob, a, unsignalled = 0) {
  const start = Math.round(a.delay * a.timescale) - a.mediaTime + a.dts[0]; // first sample, in ticks relative to the movie start
  const dur = [];
  for (let i = 0, at = 0; i < a.n; i++) {
    // The times of the file count, also after a step back in them (recorders do that between two pieces): a duration made up here
    // would shift all of the sound after it against the picture.
    const next = i + 1 < a.n ? a.dts[i + 1] - a.dts[0] : at + (a.dur[i] > 0 ? a.dur[i] : i ? dur[i - 1] : 1024);
    dur.push(Math.max(1, next - at));
    at += dur[i];
  }
  // Priming: Safari's recordings carry 2112 samples of it without saying so (Apple's players assume that number, others play the
  // sound 44 ms late). `unsignalled` writes it down for everyone; 0 leaves a file that says nothing as it is.
  const aac = a.format === 'mp4a';
  const said = aac && !!(a.hasEdit || a.roll);
  const skip = aac && !said ? Math.min(unsignalled, dur.length * 1024) : 0;
  return { type: 'audio', timescale: a.timescale, entry: a.entry, language: a.language, mediaTime: (start < 0 ? -start : 0) + skip, lead: Math.max(0, start), size: a.size, dur, off: a.off, part: slicer(blob, a), edit: said || !!skip, roll: said || !!skip };
}
