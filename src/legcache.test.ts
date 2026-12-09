import { test } from "node:test";
import assert from "node:assert/strict";
import type { NodeRef } from "./router.ts";
import { candidateSetKey, loadLegCacheBatch, writeLegCacheBatch } from "./legcache.ts";

function fakeKV() {
  const store = new Map<string, string>();
  const puts: { key: string; ttl?: number }[] = [];
  const kv = {
    async get(key: string, type?: string) {
      const v = store.get(key);
      if (v === undefined) return null;
      return type === "json" ? JSON.parse(v) : v;
    },
    async put(key: string, value: string, opts?: { expirationTtl?: number }) {
      puts.push({ key, ttl: opts?.expirationTtl });
      store.set(key, value);
    },
  } as unknown as KVNamespace;
  return { kv, puts };
}

const src: NodeRef = { tx: 1, ty: 2, dense: 3 };
const a: NodeRef = { tx: 1, ty: 2, dense: 4 };
const b: NodeRef = { tx: 1, ty: 2, dense: 9 };
const leg = { timeS: 40, lenM: 400 };

test("writeLegCacheBatch keys legs by source and sorted candidate set", async () => {
  const { kv, puts } = fakeKV();
  assert.equal(candidateSetKey([b, a]), candidateSetKey([a, b]));
  await writeLegCacheBatch(kv, "2026-12", src, new Map([[candidateSetKey([b, a]), leg]]));
  assert.deepEqual(puts, [{ key: "leg3:2026-12:1,2,3:1,2,4;1,2,9:driving", ttl: 60 * 60 * 24 * 30 }]);
});

test("loadLegCacheBatch misses on another source or version", async () => {
  const { kv } = fakeKV();
  const key = candidateSetKey([a]);
  await writeLegCacheBatch(kv, "v1", src, new Map([[key, leg]]));
  assert.deepEqual((await loadLegCacheBatch(kv, "v1", src, [key])).get(key), leg);
  assert.equal((await loadLegCacheBatch(kv, "v1", { ...src, dense: 0 }, [key])).size, 0);
  assert.equal((await loadLegCacheBatch(kv, "v2", src, [key])).size, 0);
});
