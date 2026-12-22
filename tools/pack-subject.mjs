// Makes vendor/models/subject.bin. Only needed again if the network itself is replaced:
//
//   node tools/pack-subject.mjs magic_touch.tflite vendor/models/subject.bin
//
// Source: https://storage.googleapis.com/mediapipe-models/interactive_segmenter/magic_touch/float32/1/magic_touch.tflite
// (MediaPipe "magic touch" by Google; Apache License 2.0 according to its model card). Only the convolution kernels
// change, from half floats to 8 bits with one scale per channel: 6.2 MB become 3.2 MB, the outlines stay as good.
//
// Layout, little endian: "SUB1", u32 length of the original, u32 number of kernels; per kernel 4 x u32 (byte offset in
// the original, number of values, channels, 1 = depthwise); the original without its kernels; per kernel the float32
// scales, then the int8 values. src/subject/model.js reads it.
import fs from 'node:fs';
import { readGraph, unpackModel, OP } from '../src/subject/model.js';

const [from, to] = process.argv.slice(2);
if (!from || !to) throw new Error('usage: node tools/pack-subject.mjs magic_touch.tflite subject.bin');
const file = new Uint8Array(fs.readFileSync(from));
const { tensors, ops } = readGraph(file);

const source = new Map(); // tensors that are only the float copy of a half-float one -> that one
for (const o of ops) if (o.code === OP.DEQUANT) source.set(o.out[0], o.in[0]);

const kernels = [];
for (const o of ops) {
  if (o.code !== OP.CONV && o.code !== OP.DEPTHWISE) continue;
  const t = tensors[source.get(o.in[1])];
  if (kernels.some((k) => k.at === t.at)) throw new Error('two layers share a kernel');
  if (t.size !== t.shape.reduce((a, b) => a * b, 1) * 2) throw new Error('weights are not half floats');
  const depthwise = o.code === OP.DEPTHWISE;
  kernels.push({ at: t.at, data: t.data, n: t.data.length, channels: depthwise ? t.shape[3] : t.shape[0], depthwise });
}
kernels.sort((a, b) => a.at - b.at);

/** A half float as a number. */
const number = (h) => {
  const e = (h >> 10) & 31;
  const m = h & 1023;
  return (h & 0x8000 ? -1 : 1) * (e ? (1 + m / 1024) * 2 ** (e - 15) : (m / 1024) * 2 ** -14);
};

const head = [0x31425553, file.length, kernels.length, ...kernels.flatMap((k) => [k.at, k.n, k.channels, Number(k.depthwise)])];
const parts = [Buffer.from(new Uint32Array(head).buffer)];
let at = 0;
for (const k of kernels) {
  parts.push(file.subarray(at, k.at));
  at = k.at + k.n * 2;
}
parts.push(file.subarray(at));
for (const k of kernels) {
  const per = k.n / k.channels;
  const place = k.depthwise ? (c, j) => j * k.channels + c : (c, j) => c * per + j;
  const scales = new Float32Array(k.channels);
  const values = new Int8Array(k.n);
  for (let c = 0; c < k.channels; c++) {
    let top = 0;
    for (let j = 0; j < per; j++) top = Math.max(top, Math.abs(number(k.data[place(c, j)])));
    scales[c] = top / 127 || 1;
    for (let j = 0; j < per; j++) values[place(c, j)] = Math.round(number(k.data[place(c, j)]) / scales[c]);
  }
  parts.push(Buffer.from(scales.buffer), Buffer.from(values.buffer));
}
const packed = Buffer.concat(parts);
if (unpackModel(new Uint8Array(packed)).length !== file.length) throw new Error('the packed file does not open');
fs.writeFileSync(to, packed);
console.log(to, packed.length, 'bytes,', kernels.length, 'kernels');
