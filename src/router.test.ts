import { test } from "node:test";
import assert from "node:assert/strict";
import { oneToMany, type DestGroup, type NodeRef } from "./router.ts";
import { packTileId } from "./tiles.ts";

// Synthetic tiles in the HHT0 layout tiles.ts decodes. Each test uses its own
// tile coords because the decoded-tile LRU is isolate-global.

interface Edge { from: number; to: number; timeS: number; lenM: number }

function encodeTile(
  tx: number,
  ty: number,
  coords: [number, number][],
  edges: Edge[],
  externs: NodeRef[] = [],
): ArrayBuffer {
  const n = coords.length;
  const m = edges.length;
  const e = externs.length;
  const words = 8 + n * 2 + e * 2 + (n + 1) + m * 3 + 2 + n;
  const buf = new ArrayBuffer(words * 4);
  const dv = new DataView(buf);
  dv.setUint32(0, 0x30544848, true);
  dv.setUint32(4, 1, true);
  dv.setInt32(8, tx, true);
  dv.setInt32(12, ty, true);
  dv.setUint32(16, n, true);
  dv.setUint32(20, e, true);
  dv.setUint32(24, m, true);
  dv.setUint16(28, 1, true);
  dv.setUint16(30, 1, true);
  let p = 32;
  const f32 = (v: number) => { dv.setFloat32(p, v, true); p += 4; };
  const u32 = (v: number) => { dv.setUint32(p, v, true); p += 4; };
  for (const [lat] of coords) f32(lat);
  for (const [, lon] of coords) f32(lon);
  for (const x of externs) u32(packTileId(x.tx, x.ty));
  for (const x of externs) u32(x.dense);
  const sorted = [...edges].sort((a, b) => a.from - b.from);
  let k = 0;
  for (let i = 0; i <= n; i++) {
    u32(k);
    while (k < sorted.length && sorted[k].from === i) k++;
  }
  for (const x of sorted) u32(x.to);
  for (const x of sorted) f32(x.timeS);
  for (const x of sorted) f32(x.lenM);
  u32(0);
  u32(n);
  for (let i = 0; i < n; i++) u32(i);
  return buf;
}

function fakeBucket(tiles: Map<string, ArrayBuffer>, requested: string[] = []): R2Bucket {
  return {
    async get(key: string) {
      requested.push(key);
      const buf = tiles.get(key);
      return buf ? { arrayBuffer: async () => buf.slice(0) } : null;
    },
  } as unknown as R2Bucket;
}

// Straight road 0 -> 1 -> ... -> 5, 10 s and 100 m per edge, ~111 m apart.
function chainTile(tx: number, ty: number, externs: NodeRef[] = [], extraEdges: Edge[] = []): ArrayBuffer {
  const coords: [number, number][] = [0, 1, 2, 3, 4, 5].map(i => [0, i * 0.001]);
  const edges: Edge[] = [0, 1, 2, 3, 4].map(i => ({ from: i, to: i + 1, timeS: 10, lenM: 100 }));
  return encodeTile(tx, ty, coords, [...edges, ...extraEdges], externs);
}

function group(id: string, tx: number, ty: number, dense: number[]): DestGroup {
  return {
    id,
    candidates: dense.map((d): NodeRef => ({ tx, ty, dense: d })),
    destLat: 0,
    destLon: 0.004,
  };
}

test("oneToMany gives destinations with identical candidates the same leg", async () => {
  const tx = 100, ty = 100;
  const bucket = fakeBucket(new Map([[`tiles/v/${tx}_${ty}.bin`, chainTile(tx, ty)]]));
  const out = await oneToMany(bucket, "v", { tx, ty, dense: 0 }, [
    group("d0", tx, ty, [4, 5]),
    group("d1", tx, ty, [4, 5]),
    group("d2", tx, ty, [5, 4]),
  ]);
  const want = { timeS: 40, lenM: 400 };
  assert.deepEqual(out.get("d0"), want);
  assert.deepEqual(out.get("d1"), want);
  assert.deepEqual(out.get("d2"), want);
});

test("oneToMany satisfies every destination that lists a reached candidate", async () => {
  const tx = 101, ty = 100;
  const bucket = fakeBucket(new Map([[`tiles/v/${tx}_${ty}.bin`, chainTile(tx, ty)]]));
  const out = await oneToMany(bucket, "v", { tx, ty, dense: 0 }, [
    group("d0", tx, ty, [4]),
    group("d1", tx, ty, [4, 5]),
  ]);
  assert.deepEqual(out.get("d0"), { timeS: 40, lenM: 400 });
  assert.deepEqual(out.get("d1"), { timeS: 40, lenM: 400 });
});

test("oneToMany keeps each destination's first-reached candidate", async () => {
  const tx = 102, ty = 100;
  const bucket = fakeBucket(new Map([[`tiles/v/${tx}_${ty}.bin`, chainTile(tx, ty)]]));
  const out = await oneToMany(bucket, "v", { tx, ty, dense: 0 }, [
    group("d0", tx, ty, [4, 2]),
    group("d1", tx, ty, [4]),
  ]);
  assert.deepEqual(out.get("d0"), { timeS: 20, lenM: 200 });
  assert.deepEqual(out.get("d1"), { timeS: 40, lenM: 400 });
});

test("oneToMany satisfies destinations snapped to the source node", async () => {
  const tx = 103, ty = 100;
  const bucket = fakeBucket(new Map([[`tiles/v/${tx}_${ty}.bin`, chainTile(tx, ty)]]));
  // maxSettled 0: only the source check can satisfy anything.
  const out = await oneToMany(bucket, "v", { tx, ty, dense: 0 }, [
    group("d0", tx, ty, [0, 3]),
    group("d1", tx, ty, [0]),
  ], { maxSettled: 0 });
  assert.deepEqual(out.get("d0"), { timeS: 0, lenM: 0 });
  assert.deepEqual(out.get("d1"), { timeS: 0, lenM: 0 });
});

test("oneToMany stops once a shared node satisfies the last destinations", async () => {
  const tx = 104, ty = 100;
  const far = { tx: 105, ty: 100, dense: 0 };
  // Node 5 continues into a neighbouring tile that the search must never fetch.
  const home = chainTile(tx, ty, [far], [{ from: 5, to: 6, timeS: 10, lenM: 100 }]);
  const requested: string[] = [];
  const bucket = fakeBucket(new Map([[`tiles/v/${tx}_${ty}.bin`, home]]), requested);
  const out = await oneToMany(bucket, "v", { tx, ty, dense: 0 }, [
    group("d0", tx, ty, [5]),
    group("d1", tx, ty, [5]),
  ]);
  assert.deepEqual(out.get("d0"), { timeS: 50, lenM: 500 });
  assert.deepEqual(out.get("d1"), { timeS: 50, lenM: 500 });
  assert.deepEqual(requested, [`tiles/v/${tx}_${ty}.bin`]);
});
