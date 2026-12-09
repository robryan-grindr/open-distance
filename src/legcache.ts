// Leg cache: one KV entry per (source node, destination candidate set).
// oneToMany settles a destination at whichever of its candidates it reaches
// first, so destinations that share a top-1 node can still get different legs.

import type { NodeRef, LegResult } from "./router.ts";

const LEG_TTL_S = 60 * 60 * 24 * 30;

function nodeIdStr(n: NodeRef): string { return `${n.tx},${n.ty},${n.dense}`; }

// Sorted because the leg doesn't depend on candidate order, which snapK can
// swap for nearly equidistant nodes.
export function candidateSetKey(candidates: NodeRef[]): string {
  return candidates.map(nodeIdStr).sort().join(";");
}

export function legCacheKey(version: string, src: NodeRef, candidateSet: string): string {
  // Versioned prefix lets us invalidate cached legs on router or key changes.
  return `leg3:${version}:${nodeIdStr(src)}:${candidateSet}:driving`;
}

export async function loadLegCacheBatch(
  kv: KVNamespace,
  version: string,
  src: NodeRef,
  candidateSets: string[],
): Promise<Map<string, LegResult>> {
  const out = new Map<string, LegResult>();
  await Promise.all([...new Set(candidateSets)].map(async set => {
    const v = await kv.get(legCacheKey(version, src, set), "json") as { t: number; l: number } | null;
    if (v) out.set(set, { timeS: v.t, lenM: v.l });
  }));
  return out;
}

export async function writeLegCacheBatch(
  kv: KVNamespace,
  version: string,
  src: NodeRef,
  legs: Map<string, LegResult>,
): Promise<void> {
  await Promise.all([...legs.entries()].map(([set, v]) =>
    kv.put(legCacheKey(version, src, set), JSON.stringify({ t: v.timeS, l: v.lenM }), { expirationTtl: LEG_TTL_S }),
  ));
}
