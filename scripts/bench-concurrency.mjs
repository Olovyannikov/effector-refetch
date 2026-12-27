// pnpm bench:concurrency measures overlapping reads. CI only checks the counts and outcomes.
import assert from 'node:assert/strict';
import { cpus } from 'node:os';
import { setImmediate } from 'node:timers/promises';
import { createEffect, fork, scopeBind } from 'effector';
import { createQuery } from '../dist/index.mjs';

const check = process.argv.includes('--check');
const repeats = 5;
const policies = [
  { name: 'uncached', cache: false, shared: false },
  { name: 'cached', cache: true, shared: true },
  { name: 'dedupe off', cache: { dedupe: false }, shared: false },
].map(({ name, cache, shared }) => ({
  name,
  shared,
  query: createQuery({ effect: createEffect(), concurrency: 'TAKE_EVERY', cache }),
}));

async function measure({ name, shared, query }, callers, keys) {
  const params = Array.from({ length: callers }, (_, i) => i % keys);
  const calls = Array(keys).fill(0);
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  async function handler(key) {
    calls[key]++;
    await gate;
    return key;
  }

  // A fresh fork keeps every batch cold, including the runs after warm-up.
  const scope = fork({ handlers: [[query.effect, handler]] });
  const start = scopeBind(query.startAsync, { scope });
  const begin = performance.now();
  const results = Promise.all(params.map((key) => start(key)));
  // Let pending cache lookups drain without allowing a handler to fill the cache.
  await setImmediate();
  const inFlight = scope.getState(query.$inFlight);
  const handlers = scope.getState(query.effect.inFlight);
  release();
  const values = await results;
  const ms = performance.now() - begin;

  const label = `${name}, ${callers} callers, ${keys} keys`;
  assert.equal(inFlight, callers, label);
  assert.equal(handlers, shared ? keys : callers, label);
  const expected = Array(keys).fill(0);
  for (const key of params) expected[key] = shared ? 1 : expected[key] + 1;
  assert.deepEqual(calls, expected, label);
  assert.deepEqual(values, params, label);
  assert.equal(scope.getState(query.$inFlight), 0, label);
  assert.equal(scope.getState(query.effect.inFlight), 0, label);
  assert.equal(scope.getState(query.$fetching), false, label);
  return { policy: name, callers, keys, handlers, ms };
}

if (check) {
  // 101 callers also exercise uneven groups of ten keys.
  for (const keys of [1, 10, 101]) {
    for (const policy of policies) await measure(policy, 101, keys);
  }
  console.log('Concurrent reads passed for repeated, mixed and distinct keys');
} else {
  for (const policy of policies) await measure(policy, 100, 10);
  const rows = [];
  for (const callers of [100, 1000]) {
    for (const keys of [1, 10, callers]) {
      const samples = policies.map(() => []);
      for (let round = 0; round < repeats; round++) {
        for (let i = 0; i < policies.length; i++) {
          const index = (round + i) % policies.length;
          samples[index].push(await measure(policies[index], callers, keys));
        }
      }
      for (const group of samples) {
        const median = group.sort((a, b) => a.ms - b.ms)[Math.floor(repeats / 2)];
        rows.push({ ...median, ms: Number(median.ms.toFixed(2)) });
      }
    }
  }
  console.log(process.version, cpus()[0]?.model, 'median of', repeats, 'runs');
  console.table(rows);
}
