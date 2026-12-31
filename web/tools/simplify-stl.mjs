// Decimate a binary STL by vertex clustering and write a compact binary mesh:
//   magic "RKT1" (4 bytes) | uint32 nVerts | uint32 nTris | Float32 verts[3*nVerts] | Uint32 indices[3*nTris]
// Usage: node simplify-stl.mjs input.stl output.bin [grid_mm=2.0]
import fs from 'node:fs';

const [, , input, output, gridArg] = process.argv;
if (!input || !output) {
  console.error('usage: node simplify-stl.mjs input.stl output.bin [grid_mm]');
  process.exit(1);
}
const grid = Math.max(0.05, parseFloat(gridArg || '2.0'));
const buf = fs.readFileSync(input);
const nTri = buf.readUInt32LE(80);
if (!nTri || 84 + nTri * 50 !== buf.length) {
  console.error(`not a binary STL or unexpected size (${buf.length} bytes, ${nTri} tris)`);
  process.exit(1);
}

const map = new Map();
const pos = [];
const getV = (x, y, z) => {
  const k = `${Math.round(x / grid)},${Math.round(y / grid)},${Math.round(z / grid)}`;
  let i = map.get(k);
  if (i === undefined) {
    i = pos.length / 3;
    pos.push(x, y, z);
    map.set(k, i);
  }
  return i;
};

const seen = new Set();
const idx = [];
let off = 84;
for (let t = 0; t < nTri; t++, off += 50) {
  const a = getV(buf.readFloatLE(off + 12), buf.readFloatLE(off + 16), buf.readFloatLE(off + 20));
  const b = getV(buf.readFloatLE(off + 24), buf.readFloatLE(off + 28), buf.readFloatLE(off + 32));
  const c = getV(buf.readFloatLE(off + 36), buf.readFloatLE(off + 40), buf.readFloatLE(off + 44));
  if (a === b || b === c || a === c) continue;
  const s = [a, b, c].sort((x, y) => x - y).join('-');
  if (seen.has(s)) continue;
  seen.add(s);
  idx.push(a, b, c);
}
const nVerts = pos.length / 3;
const nOut = idx.length / 3;
const out = Buffer.alloc(12 + nVerts * 12 + nOut * 12);
out.write('RKT1', 0, 'ascii');
out.writeUInt32LE(nVerts, 4);
out.writeUInt32LE(nOut, 8);
let p = 12;
for (const v of pos) {
  out.writeFloatLE(v, p);
  p += 4;
}
for (const i of idx) {
  out.writeUInt32LE(i, p);
  p += 4;
}
fs.writeFileSync(output, out);
console.log(`${input}: ${nTri} tris -> ${nOut} tris, ${nVerts} verts, ${(out.length / 1024).toFixed(1)} KB -> ${output}`);
