import { test } from "node:test";
import assert from "node:assert/strict";
import type { NodeRef } from "./router.ts";
import { candidateSetKey, legCacheKey, loadLegCacheBatch, writeLegCacheBatch } from "./legcache.ts";

function fakeKV(puts: { key: string; ttl?: number }[] = []): KVNamespace {
  const store = new Map<string, string>();
  return {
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
}

test("key carries the prefix, version, source and sorted candidate set", () => {
  const a: NodeRef = { tx: 1, ty: 2, dense: 4 };
  const b: NodeRef = { tx: 1, ty: 2, dense: 9 };
  assert.equal(candidateSetKey([b, a]), candidateSetKey([a, b]));
  assert.equal(
    legCacheKey("2026-12", { tx: 1, ty: 2, dense: 3 }, candidateSetKey([b, a])),
    "leg3:2026-12:1,2,3:1,2,4;1,2,9:driving",
  );
});

test("legs are scoped to their source and version and expire after 30 days", async () => {
  const puts: { key: string; ttl?: number }[] = [];
  const kv = fakeKV(puts);
  const set = candidateSetKey([{ tx: 1, ty: 2, dense: 4 }]);
  const leg = { timeS: 40, lenM: 400 };
  await writeLegCacheBatch(kv, "v1", { tx: 1, ty: 2, dense: 0 }, new Map([[set, leg]]));
  assert.deepEqual(puts.map(p => p.ttl), [60 * 60 * 24 * 30]);
  assert.deepEqual((await loadLegCacheBatch(kv, "v1", { tx: 1, ty: 2, dense: 0 }, [set])).get(set), leg);
  assert.equal((await loadLegCacheBatch(kv, "v1", { tx: 1, ty: 2, dense: 1 }, [set])).size, 0);
  assert.equal((await loadLegCacheBatch(kv, "v2", { tx: 1, ty: 2, dense: 0 }, [set])).size, 0);
});
