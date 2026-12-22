// What to ask the outline network, and what to accept from its answer. Plain arithmetic, no graphics.
//
// An outline is size x size bytes (0 = background, 255 = subject) over the whole picture, stretched to a square.
// The person model's mask is w x h bytes of the same kind.

/** Below this share of clearly recognised person there is nobody to keep sharp. */
export const MIN_PEOPLE = 0.03;
const SURE = 153; // of 255: the person model is confident
/**
 * Half-certain points per point of the edge, for outlines of 512 x 512. Where the network finds a thing, its edge is
 * crisp; in a landscape or on an empty wall it fades out. Measured: 31 of 31 good outlines are below, and 2 of 39
 * landscapes.
 */
const MAX_FADE = 5;

/**
 * What stays sharp in a picture. In this order: what the user tapped, the people, the main thing in the middle.
 * @param {object} o
 * @param {((points: number[][]) => Promise<Uint8Array>) | null} o.ask runs the network; null when it is not available
 * @param {number} o.size of its outlines
 * @param {number[] | null} o.tap [x, y] in 0..1
 * @param {() => Promise<{mask: Uint8Array, w: number, h: number} | null>} o.people who is in the picture; only asked when the tap has found nothing
 * @returns {Promise<{kind: 'tap' | 'people' | 'person model' | 'thing' | 'none', mask?: Uint8Array, w?: number, h?: number,
 *   coarse?: boolean, share?: number, runs: number}>} coarse: the outline comes from the person model alone
 */
export async function findSubject({ ask, size, tap, people: look }) {
  let runs = 0;
  const outline = (points) => (runs++, ask(points));
  const fine = (kind, mask, share) => ({ kind, mask, w: size, h: size, share, runs });

  if (tap && ask) {
    const m = dropIslands(await outline([tap]), size, [tap]);
    const { share } = shape(m, size);
    if (share > 0.001 && share < 0.97) return fine('tap', m, share); // the user decides, so nearly everything goes
  }
  let spare = null;
  const people = await look();
  if (people) {
    const share = peopleShare(people);
    if (share >= MIN_PEOPLE) {
      const { w, h } = people;
      const spread = spreadPoints(people.mask, w, h, SURE);
      if (ask && spread) {
        let points = spread.points;
        let m = await outline(points);
        // Someone the network left out gets points of their own.
        const missed = people.mask.map((v, i) => (v > SURE && m[at(i, w, h, size)] < 128 ? 1 : 0));
        const more = spreadPoints(missed, w, h, 0, { max: 16 - points.length, minShare: 0, depth: spread.depth });
        if (more) {
          points = [...points, ...more.points];
          m = await outline(points);
        }
        // It may add what a person holds or sits on, but not lose people or take in half the picture.
        const { kept, grown } = agreement(people, m, size);
        if (kept > 0.75 && grown < 2.5) return fine('people', dropIslands(m, size, points), share);
      }
      spare = { kind: 'person model', mask: people.mask, w, h, coarse: true, share, runs };
      if (!ask || certain(people)) return spare;
      // Nobody but a vague patch: most often an animal or food, so the main thing is tried first.
    }
  }
  if (ask) {
    const middle = [[0.5, 0.5]];
    const m = await outline(middle);
    const { fade } = shape(m, size);
    const s = shape(dropIslands(m, size, middle), size);
    if (fade <= MAX_FADE && s.share >= 0.02 && s.share <= 0.75 && s.border <= 0.5) return fine('thing', m, s.share);
  }
  return spare ? { ...spare, runs } : { kind: 'none', runs };
}

/** Share of the picture in which the person model is confident. */
export function peopleShare({ mask }) {
  let n = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i] > SURE) n++;
  return n / mask.length;
}

/** The person model is certain about most of what it found. */
function certain({ mask }) {
  let n = 0;
  let top = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] > 127) n++;
    if (mask[i] > 230) top++;
  }
  return top >= 0.75 * n;
}

/**
 * Does the finished picture still show the photo? In the background WebKit refuses graphics work without an error, and
 * the picture comes out black.
 * @param {ArrayLike<number>} made  @param {ArrayLike<number>} photo brightness (0..255) of both on the same coarse grid
 */
export function resembles(made, photo) {
  const n = photo.length;
  const mean = (v) => Array.prototype.reduce.call(v, (s, x) => s + x, 0) / n;
  const [ma, mb] = [mean(made), mean(photo)];
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < n; i++) {
    const a = made[i] - ma;
    const b = photo[i] - mb;
    ab += a * b;
    aa += a * a;
    bb += b * b;
  }
  if (bb < 9 * n) return Math.abs(ma - mb) <= 10 + mb / 3; // an even picture: only its brightness can tell
  return ab > 0.5 * Math.sqrt(aa * bb);
}

/** Pixel i of a w x h mask -> the pixel of a size x size outline at the same place. */
const at = (i, w, h, size) => Math.floor(((Math.floor(i / w) + 0.5) / h) * size) * size + Math.floor((((i % w) + 0.5) / w) * size);

/** How much of the people an outline keeps, and how much larger than them it is. */
function agreement({ mask, w, h }, outline, size) {
  let sure = 0;
  let kept = 0;
  let person = 0;
  let all = 0;
  for (let i = 0; i < mask.length; i++) {
    const inside = outline[at(i, w, h, size)] > 127;
    if (inside) all++;
    if (mask[i] > 127) person++;
    if (mask[i] > SURE) {
      sure++;
      if (inside) kept++;
    }
  }
  return { kept: kept / Math.max(1, sure), grown: all / Math.max(1, person) };
}

/**
 * Share of the picture an outline covers; share of the picture's border it touches (a background touches most of it);
 * and how its edge fades out, see MAX_FADE.
 */
export function shape(outline, size) {
  const t = Math.max(2, size >> 6);
  let n = 0;
  let border = 0;
  let edge = 0;
  let half = 0;
  for (let y = 0, i = 0; y < size; y++) {
    for (let x = 0; x < size; x++, i++) {
      const v = outline[i];
      const inside = v > 127;
      if (v > 25 && v < 230) half++;
      if (x && inside !== outline[i - 1] > 127) edge++;
      if (y && inside !== outline[i - size] > 127) edge++;
      if (!inside) continue;
      n++;
      if (x < t || y < t || x >= size - t || y >= size - t) border++;
    }
  }
  return { share: n / (size * size), border: border / (4 * t * (size - t)), fade: half / Math.max(1, edge) };
}

/**
 * Remove small loose pieces: sharp specks in a blurred background look like mistakes. A piece stays when a point
 * lies in it or when it has at least `keep` of the size of the piece with the point. Works in place.
 */
export function dropIslands(outline, size, points, keep = 0.05) {
  const label = new Uint16Array(size * size);
  const stack = new Int32Array(size * size);
  const area = [0];
  for (let seed = 0; seed < outline.length; seed++) {
    if (outline[seed] < 26 || label[seed]) continue; // the faint fringe belongs to its piece
    if (area.length > 65000) return outline;
    const id = area.length;
    let n = 1;
    let count = 0;
    stack[0] = seed;
    label[seed] = id;
    const visit = (i) => {
      if (label[i] || outline[i] < 26) return;
      label[i] = id;
      stack[n++] = i;
    };
    while (n) {
      const i = stack[--n];
      const x = i % size;
      if (outline[i] > 127) count++;
      if (x > 0) visit(i - 1);
      if (x < size - 1) visit(i + 1);
      if (i >= size) visit(i - size);
      if (i < size * (size - 1)) visit(i + size);
    }
    area.push(count);
  }
  const hit = new Set();
  const place = (v) => Math.min(size - 1, Math.floor(v * size));
  const near = Math.max(2, size >> 6); // a tap is not exact
  for (const [u, v] of points) {
    for (let y = Math.max(0, place(v) - near); y <= Math.min(size - 1, place(v) + near); y++) {
      for (let x = Math.max(0, place(u) - near); x <= Math.min(size - 1, place(u) + near); x++) if (label[y * size + x]) hit.add(label[y * size + x]);
    }
  }
  let main = 1;
  for (const id of hit.size ? hit : area.keys()) main = Math.max(main, area[id]);
  for (let i = 0; i < outline.length; i++) if (label[i] && !hit.has(label[i]) && area[label[i]] < keep * main) outline[i] = 0;
  return outline;
}

/**
 * Points inside a mask, each as far from its edge as possible and away from the earlier ones, so that everyone in a
 * group gets one. The first is the best single point. Null when the mask is smaller than `minShare` of the picture.
 * @param {{max?: number, minShare?: number, ratio?: number, gap?: number, depth?: number}} o
 *        depth: only points at least `ratio` as deep as this one (default: the first point found)
 * @returns {{points: number[][], depth: number} | null}
 */
export function spreadPoints(mask, w, h, threshold, { max = 8, minShare = MIN_PEOPLE, ratio = 0.35, gap = 1.2, depth = 0 } = {}) {
  const d = new Float32Array(w * h); // distance to the outside in two passes; the picture's edge counts as outside
  let n = 0;
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      if (!(mask[i] > threshold)) continue;
      n++;
      d[i] = x && y ? Math.min(d[i - 1] + 1, d[i - w] + 1, d[i - w - 1] + 1.414, x < w - 1 ? d[i - w + 1] + 1.414 : 1) : 1;
    }
  }
  if (!n || n < minShare * w * h) return null;
  for (let y = h - 1, i = w * h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--, i--) {
      if (!d[i]) continue;
      if (x === w - 1 || y === h - 1) d[i] = 1;
      else d[i] = Math.min(d[i], d[i + 1] + 1, d[i + w] + 1, d[i + w + 1] + 1.414, x ? d[i + w - 1] + 1.414 : 1);
    }
  }
  const points = [];
  while (points.length < max) {
    let best = 0;
    let where = -1;
    for (let i = 0; i < d.length; i++) {
      if (!d[i]) continue;
      let v = d[i];
      if (!points.length) {
        // the first one prefers the middle of the picture
        const cx = ((i % w) + 0.5) / w - 0.5;
        const cy = (Math.floor(i / w) + 0.5) / h - 0.5;
        v *= Math.exp(-(cx * cx + cy * cy) / 0.245);
      }
      if (v > best) {
        best = v;
        where = i;
      }
    }
    if (where < 0 || d[where] < 2 || (depth && d[where] < ratio * depth)) break;
    depth = depth || d[where];
    const x = where % w;
    const y = Math.floor(where / w);
    const r = gap * d[where];
    points.push([(x + 0.5) / w, (y + 0.5) / h]);
    for (let v = Math.max(0, Math.ceil(y - r)); v <= Math.min(h - 1, y + r); v++) {
      for (let u = Math.max(0, Math.ceil(x - r)); u <= Math.min(w - 1, x + r); u++) if ((u - x) ** 2 + (v - y) ** 2 <= r * r) d[v * w + u] = 0;
    }
  }
  return points.length ? { points, depth } : null;
}
