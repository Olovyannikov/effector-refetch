// Run after pnpm build with node --expose-gc scripts/bench-store-cache.mjs
import assert from 'node:assert/strict';
import { allSettled, fork, serialize } from 'effector';
import { $queryCache, createQuery, dehydrate, inMemoryCache } from '../dist/index.mjs';

let calls = 0;
const items = createQuery({
  name: 'items',
  handler: (id) => {
    calls++;
    return { id, label: 'item-' + id };
  },
  cache: { serialize: true },
});

function heap() {
  globalThis.gc();
  return process.memoryUsage().heapUsed;
}

async function measure(count, adapter) {
  const scope = adapter ? fork({ values: [[$queryCache, adapter]] }) : fork();
  const pass = async () => {
    const start = performance.now();
    for (let params = 0; params < count; params++) await allSettled(items.prefetch, { scope, params });
    return Math.round(performance.now() - start);
  };
  calls = 0;
  const before = heap();
  const writeMs = await pass();
  const hitMs = await pass();
  assert.equal(calls, count);
  const heapKiB = Math.round((heap() - before) / 1024);
  const snapshot = adapter ? dehydrate(adapter) : serialize(scope);
  assert.equal((adapter ? snapshot : snapshot['er/items/$cache']).length, count);
  return {
    cache: adapter ? 'adapter' : 'store',
    count,
    writeMs,
    hitMs,
    heapKiB,
    bytes: Buffer.byteLength(JSON.stringify(snapshot)),
  };
}

if (!globalThis.gc) throw new Error('Run with --expose-gc');
const rows = [];
for (const count of [300, 100, 1000, 2000]) {
  for (const adapter of [null, inMemoryCache()]) {
    const row = await measure(count, adapter);
    if (count !== 300) rows.push(row);
  }
}
console.table(rows);
