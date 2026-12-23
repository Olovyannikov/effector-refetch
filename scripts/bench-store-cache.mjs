// pnpm bench:cache runs the measurements. CI checks the same scenarios without timing thresholds.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { cpus } from 'node:os';
import { setImmediate } from 'node:timers/promises';
import { allSettled, createWatch, fork, scopeBind, serialize } from 'effector';
import { $queryCache, createQuery, dehydrate, hydrate, inMemoryCache } from '../dist/index.mjs';

const fresh = 30_000;
const maxAge = 300_000;
const capacity = 100;
const epoch = 1_700_000_000_000;
const check = process.argv.includes('--check');
const repeats = 5;
let now = epoch;
let calls = 0;

// Allocate a distinct flat 1 KiB ASCII string on each handler call.
function handler(id) {
  calls++;
  const bytes = Buffer.alloc(1024, 97 + (id % 26));
  bytes.write(String(id));
  return { id, body: bytes.toString('ascii') };
}

const items = createQuery({ name: 'items', handler, cache: { serialize: true } });
const bounded = createQuery({ name: 'bound', handler, cache: { staleAfter: fresh } });
const policies = [
  { name: 'store+SSR', query: items },
  { name: 'adapter', query: items, adapter: () => inMemoryCache() },
  { name: 'candidate', query: bounded, adapter: () => inMemoryCache({ maxAge, maxEntries: capacity }) },
];

// Restore through JSON and the public API. The read probes use an independent
// client so refreshing a stale response cannot reset the expiry clock.
async function restore(policy, json) {
  const { values, cache } = JSON.parse(json);
  const scope = fork({ values });
  const adapter = policy.adapter?.();
  if (adapter) {
    hydrate(adapter, cache);
    await allSettled($queryCache, { scope, params: adapter });
  }
  return { scope, adapter, read: scopeBind(policy.query.cache.read, { scope }) };
}

async function checkTransfer(policy, json, count) {
  const limited = policy.query === bounded;
  const last = count - 1;
  now = epoch;
  const { read, adapter } = await restore(policy, json);
  now = epoch + fresh - 1;
  const hit = await read(last);
  assert.equal(hit.value.id, last);
  assert.equal(hit.value.body.length, 1024);
  assert.equal(hit.storedAt, epoch);
  assert.equal(hit.fresh, true);
  assert.equal((await read(0)) === null, limited && count > capacity);
  now++;
  assert.equal((await read(last)).fresh, !limited);
  now = epoch + maxAge - 1;
  assert.equal((await read(last)).value.id, last);
  now++;
  // maxAge is checked by get(). Dehydrating untouched old entries still includes them.
  if (limited) assert.equal(dehydrate(adapter).length, Math.min(count, capacity));
  assert.equal((await read(last)) === null, limited);
  if (limited) assert.equal(dehydrate(adapter).length, Math.min(count, capacity) - 1);
}

async function heap() {
  if (check) return 0;
  await setImmediate();
  globalThis.gc();
  return process.memoryUsage().heapUsed;
}

async function measure(policy, count) {
  now = epoch;
  const { query } = policy;
  const limited = query === bounded;
  const adapter = policy.adapter?.();
  const scope = adapter ? fork({ values: [[$queryCache, adapter]] }) : fork();
  let updates = 0;
  const stop = createWatch({ unit: query.$state.updates, scope, fn: () => updates++ });

  async function pass(target, first, expected) {
    calls = 0;
    const start = performance.now();
    for (let params = first; params < count; params++) {
      await allSettled(query.prefetch, { scope: target, params });
    }
    const ms = performance.now() - start;
    assert.equal(calls, expected, `${policy.name} at ${now - epoch} ms`);
    return { ms, calls };
  }

  const before = await heap();
  const fill = await pass(scope, 0, count);
  const heapKiB = ((await heap()) - before) / 1024;
  const values = serialize(scope);
  const cache = adapter ? dehydrate(adapter) : undefined;
  const entries = (cache ?? values['er/items/$cache']).length;
  assert.equal(entries, limited ? Math.min(count, capacity) : count);
  const json = JSON.stringify({ values, cache });

  now = epoch + 1000;
  const hot = await pass(scope, count - capacity, 0);
  // In ascending order, each miss can evict a key before the scan reaches it.
  now = epoch + 2000;
  const scan = await pass(scope, 0, limited && count > capacity ? count : 0);
  stop();
  assert.equal(updates, 0);

  // Replay the original snapshot, independent of the scan's evictions.
  const client = await restore(policy, json);
  now = epoch + fresh - 1;
  await pass(client.scope, count - capacity, 0);
  now = epoch + fresh;
  const stale = await pass(client.scope, count - capacity, limited ? capacity : 0);
  await checkTransfer(policy, json, count);
  return {
    policy: policy.name,
    count,
    entries,
    heapKiB,
    bytes: Buffer.byteLength(json),
    fillMs: fill.ms,
    hotMs: hot.ms,
    scanMs: scan.ms,
    hotCalls: hot.calls,
    scanCalls: scan.calls,
    callsAt30s: stale.calls,
    updates,
  };
}

async function run() {
  if (check) {
    for (const policy of policies) {
      await measure(policy, capacity);
      await measure(policy, capacity + 1);
    }
    console.log('Cache policies passed at and above capacity');
    return;
  }
  if (!globalThis.gc) throw new Error('Run with --expose-gc');
  for (const policy of policies) await measure(policy, 300);
  const rows = [];
  for (const count of [100, 1000, 2000]) {
    const samples = policies.map(() => []);
    for (let round = 0; round < repeats; round++) {
      for (let i = 0; i < policies.length; i++) {
        const index = (round + i) % policies.length;
        samples[index].push(await measure(policies[index], count));
      }
    }
    for (const group of samples) {
      const row = { ...group[0] };
      for (const key of ['heapKiB', 'fillMs', 'hotMs', 'scanMs']) {
        const sorted = group.map((sample) => sample[key]).sort((a, b) => a - b);
        row[key] = Number(sorted[Math.floor(repeats / 2)].toFixed(2));
      }
      rows.push(row);
    }
  }
  console.log(process.version, cpus()[0]?.model, 'median of', repeats, 'runs');
  console.table(rows);
}

// Only the cache clock advances in steps. performance.now() measures elapsed time.
const realNow = Date.now;
try {
  Date.now = () => now;
  await run();
} finally {
  Date.now = realNow;
}
