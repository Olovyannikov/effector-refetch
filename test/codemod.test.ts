import { resolve } from 'node:path';
import { ModuleKind, ModuleResolutionKind, Project, ScriptTarget } from 'ts-morph';
import { describe, it, expect } from 'vitest';
// @ts-expect-error — plain .mjs helper, no type declarations
import { migrateCode, transformSourceFile } from '../codemod/transform.mjs';

function run(code: string): string {
  const out = migrateCode(code) as string;
  expect(migrateCode(out)).toBe(out);
  return out;
}

function migrationProject() {
  return new Project({
    compilerOptions: {
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      target: ScriptTarget.ES2022,
      module: ModuleKind.ESNext,
      moduleResolution: ModuleResolutionKind.Bundler,
      paths: { 'effector-refetch': [resolve('src/index.ts')] },
      types: [],
    },
  });
}

const responseFormats = `import { createJsonQuery as read, createJsonMutation as write, createContract } from 'effector-refetch';
const request = { url: '/v' };
const format = 'text';
const contract = createContract<string | null>({ isData: raw => typeof raw === 'string' });
export const notes = read({ request, response: { format, contract } });
export const page = write({ request, response: { 'format': 'text', 'contract': contract } });
export const user = read({ request, response: { format: 'json' } });
export const file = write({ request, response: { format: 'blob' } });
export const bytes = read({ request, response: { ['format']: 'arrayBuffer' } });
export const parsed = write({
  request,
  response: { format: 'text', contract: createContract({ parse: raw => Number(raw) }) },
  mapData: ({ result }) => result.toFixed(),
});`;

const legacyResponse = `import { createJsonQuery as read, createContract as check } from '@farfetched/core';
const contract = check<number>({ isData: raw => typeof raw === 'number' });
export const count = read({
  request: { url: '/count' },
  response: {
    format: 'json',
    contract,
    validate: ({ result }) => result > 0,
    mapData: ({ result }) => result.toFixed(),
  },
});`;

describe('farfetched → effector-refetch codemod', () => {
  it('rewrites the import source', () => {
    const out = run(`import { createQuery, connectQuery } from '@farfetched/core';`);
    expect(out).toContain(`from 'effector-refetch'`);
    expect(out).not.toContain('@farfetched/core');
    expect(out).toContain('createQuery');
    expect(out).toContain('connectQuery');
  });

  it('folds retry/cache/concurrency operators into the createQuery config', () => {
    const out = run(`
import { createQuery, retry, cache, concurrency } from '@farfetched/core';
const userQuery = createQuery({ effect: fetchUserFx });
retry(userQuery, { times: 3 });
cache(userQuery, { staleAfter: 60000 });
concurrency(userQuery, { strategy: 'TAKE_LATEST' });
`);
    // operators folded inline
    expect(out).toContain('retry: { times: 3 }');
    expect(out).toContain('cache: { staleAfter: 60000 }');
    expect(out).toContain("concurrency: 'TAKE_LATEST'");
    // standalone calls removed
    expect(out).not.toMatch(/retry\(userQuery/);
    expect(out).not.toMatch(/cache\(userQuery/);
    expect(out).not.toMatch(/concurrency\(userQuery/);
    // now-unused operator imports dropped → only createQuery left in the import
    expect(out).toMatch(/import\s*{\s*createQuery\s*}\s*from 'effector-refetch'/);
  });

  it('cache() with no options folds to cache: true', () => {
    const out = run(`
import { createQuery, cache } from '@farfetched/core';
const q = createQuery({ effect: fx });
cache(q);
`);
    expect(out).toContain('cache: true');
    expect(out).not.toMatch(/cache\(q\)/);
  });

  it('leaves operators on a dynamic/unknown target untouched', () => {
    const out = run(`
import { createQuery, retry } from '@farfetched/core';
retry(someExternalQuery, { times: 2 });
`);
    // can't statically fold -> keep the call and the import
    expect(out).toMatch(/retry\(someExternalQuery/);
    expect(out).toContain('retry');
    expect(out).toContain(`from 'effector-refetch'`);
  });

  it('does not touch non-farfetched imports', () => {
    const code = `import { createStore } from 'effector';\nconst $x = createStore(0);\n`;
    expect(run(code)).toContain(`from 'effector'`);
  });

  it('a conflicting operator call overwrites the inline option (last wins, like farfetched runtime)', () => {
    const out = run(`
import { createQuery, concurrency } from '@farfetched/core';
const q = createQuery({ effect: fx, concurrency: 'TAKE_FIRST' });
concurrency(q, { strategy: 'TAKE_EVERY' });
`);
    // the operator ran after createQuery -> its strategy is the effective one
    expect(out).toContain("concurrency: 'TAKE_EVERY'");
    expect(out).not.toContain('TAKE_FIRST');
    expect(out).not.toMatch(/concurrency\(q/);
  });

  it('folds concurrency with a lane key as the object form', () => {
    const out = run(`
import { createQuery, concurrency } from '@farfetched/core';
const q = createQuery({ effect: fx });
concurrency(q, { strategy: 'TAKE_LATEST', key: (p) => p.id });
`);
    expect(out).toContain("concurrency: { strategy: 'TAKE_LATEST', key: (p) => p.id }");
    expect(out).not.toMatch(/^concurrency\(q/m);
  });

  it('keeps a concurrency call with unknown extras and annotates it', () => {
    const out = run(`
import { createQuery, concurrency } from '@farfetched/core';
const q = createQuery({ effect: fx });
concurrency(q, { strategy: 'TAKE_LATEST', abortAll });
`);
    expect(out).toMatch(/concurrency\(q, \{ strategy: 'TAKE_LATEST', abortAll \}\)/);
    expect(out).toContain("TODO(effector-refetch-codemod): 'abortAll'");
  });

  it('folds timeout, translating the farfetched { after } shape', () => {
    const out = run(`
import { createQuery, timeout } from '@farfetched/core';
const q = createQuery({ effect: fx });
timeout(q, { after: 5000 });
`);
    expect(out).toContain('timeout: 5000');
    expect(out).not.toMatch(/timeout\(q/);
    expect(out).not.toMatch(/import\s*{[^}]*timeout[^}]*}/);
  });

  it('folds operators into createMutation and createJsonQuery configs too', () => {
    const out = run(`
import { createMutation, createJsonQuery, retry, cache } from '@farfetched/core';
const m = createMutation({ effect: fx });
retry(m, { times: 2 });
const jq = createJsonQuery({ request: { url: '/x', method: 'GET' } });
cache(jq, { staleAfter: 1000 });
`);
    expect(out).toContain('retry: { times: 2 }');
    expect(out).toContain('cache: { staleAfter: 1000 }');
    expect(out).not.toMatch(/retry\(m/);
    expect(out).not.toMatch(/cache\(jq/);
  });

  it('keeps still-used names without an effector-refetch equivalent on @farfetched/core, annotated', () => {
    const out = run(`
import { createQuery, declareParams, attachOperation } from '@farfetched/core';
const q = createQuery({ effect: fx });
const params = declareParams<number>();
const attached = attachOperation(q);
`);
    expect(out).toMatch(/import\s*{\s*createQuery\s*}\s*from 'effector-refetch'/);
    expect(out).toMatch(/import\s*{\s*declareParams,\s*attachOperation\s*}\s*from '@farfetched\/core'/);
    expect(out).toContain('TODO(effector-refetch-codemod): declareParams, attachOperation');
  });

  it('silently drops unknown names that are no longer referenced anywhere', () => {
    const out = run(`
import { createQuery, declareParams } from '@farfetched/core';
const q = createQuery({ effect: fx });
`);
    expect(out).toMatch(/import\s*{\s*createQuery\s*}\s*from 'effector-refetch'/);
    expect(out).not.toContain('declareParams');
    expect(out).not.toContain('@farfetched/core');
  });

  it('rewrites contract adapter packages to the main entry (with the runtypes rename)', () => {
    const out = run(`
import { zodContract } from '@farfetched/zod';
import { runtypeContract } from '@farfetched/runtypes';
`);
    expect(out).toMatch(/import\s*{\s*zodContract\s*}\s*from 'effector-refetch'/);
    expect(out).toMatch(/import\s*{\s*runtypesContract as runtypeContract\s*}\s*from 'effector-refetch'/);
    expect(out).not.toContain('@farfetched/zod');
    expect(out).not.toContain('@farfetched/runtypes');
  });

  it('annotates incompatible shapes instead of migrating them silently', () => {
    const out = run(`
import { createQuery, update, keepFresh, retry } from '@farfetched/core';
const q = createQuery({ effect: fx });
update(q, { on: doneFx, by: { success: () => ({ result: [] }) } });
keepFresh(q, { automatically: true });
retry(q, { times: 3, otherwise: failFx });
`);
    expect(out).toContain('update() takes { query, on, fn }');
    expect(out).toContain("'automatically' has no equivalent");
    expect(out).toContain("retry 'otherwise' has no equivalent");
    // the incompatible retry call is kept, not half-migrated
    expect(out).toMatch(/retry\(q, \{ times: 3, otherwise: failFx \}\)/);
  });

  it('migrates the createJsonQuery shape: drops declareParams, hoists response.mapData/validate', () => {
    const out = run(`
import { createJsonQuery, declareParams } from '@farfetched/core';
const q = createJsonQuery({
  params: declareParams<{ id: number }>(),
  request: { url: '/api/user', method: 'GET' },
  response: {
    contract: userContract,
    mapData: ({ result }) => result.user,
    validate: ({ result }) => result.ok,
  },
});
`);
    // params dropped, typing pointer left behind
    expect(out).not.toContain('declareParams');
    expect(out).toContain('createJsonQuery<{ id: number }, Response>');
    // mapData/validate hoisted to the top level, contract stays in response
    expect(out).toMatch(/mapData: \(\{ result \}\) => result\.user/);
    expect(out).toMatch(/validate: \(\{ result \}\) => result\.ok/);
    // contract stays as the only thing left inside response
    expect(out).toMatch(/response: \{\s*contract: userContract\s*\}/);
    // the now-unused declareParams import vanished entirely (no TODO for it)
    expect(out).toMatch(/import\s*{\s*createJsonQuery\s*}\s*from 'effector-refetch'/);
    expect(out).not.toContain('@farfetched/core');
  });

  it('leaves supported response formats and contracts byte-identical', () => {
    expect(run(responseFormats)).toBe(responseFormats);
  });

  it('keeps the format and legacy predicate contract together when hoisting callbacks', () => {
    const out = run(legacyResponse);
    expect(out).not.toContain('TODO');
    expect(out).toContain("from 'effector-refetch'");
    expect(out).toMatch(/response: \{\s*format: 'json',\s*contract,?\s*\}/);
    expect(out).toContain('validate: ({ result }) => result > 0');
    expect(out).toContain('mapData: ({ result }) => result.toFixed()');
  });

  it.each(["'arraybuffer'", "('xml' as const)", '{ source: $format, fn: read }', 'false'])(
    'flags an unsupported response format without changing %s',
    (value) => {
      const out = run(`import { createJsonMutation } from '@farfetched/core';
const m = createJsonMutation({ request, response: { format: ${value} } });`);
      expect(out).toContain(`format: ${value}`);
      expect(out).toContain('response.format');
      expect(out).toContain('arrayBuffer');
      expect(out.match(/TODO\(effector-refetch-codemod\)/g)).toHaveLength(1);
    },
  );

  it('preserves both callbacks when a nested response mapping conflicts with the top level', () => {
    const out = run(`import { createJsonQuery } from '@farfetched/core';
const q = createJsonQuery({ request, 'mapData': outer, response: { 'format': 'text', 'mapData': inner } });`);
    expect(out).toContain("'mapData': outer");
    expect(out).toContain("'mapData': inner");
    expect(out).toContain('response.mapData');
    expect(out).not.toContain('response.format');
  });

  it('flags sourced response.mapData and unknown response fields instead of hoisting', () => {
    const out = run(`
import { createJsonQuery } from '@farfetched/core';
const q = createJsonQuery({
  request: { url: '/x', method: 'GET' },
  response: {
    format: 'text',
    mapData: { source: $lang, fn: (lang, { result }) => result[lang] },
    status: { expected: [200] },
  },
});
`);
    expect(out).toContain('response.mapData with { source } has no equivalent');
    expect(out).toContain('response.status has no equivalent');
    expect(out).not.toContain('response.format');
    // the sourced mapData is left in place for hand-migration
    expect(out).toMatch(/response:[\s\S]*mapData:[\s\S]*source: \$lang/);
  });

  it('rewrites unused chainRoute(...startChain(q)) to attachToRoute and cleans the imports', () => {
    const out = run(`
import { chainRoute } from 'atomic-router';
import { startChain } from '@farfetched/atomic-router';
import { createQuery } from '@farfetched/core';
const postQuery = createQuery({ effect: fx });
chainRoute({ route: postRoute, ...startChain(postQuery) });
`);
    expect(out).toContain('attachToRoute({ route: postRoute, query: postQuery });');
    expect(out).not.toContain('chainRoute');
    expect(out).not.toContain('startChain');
    expect(out).not.toContain('@farfetched/atomic-router');
    expect(out).not.toContain(`'atomic-router'`);
    // attachToRoute joined the effector-refetch import
    expect(out).toMatch(/import\s*{\s*createQuery,\s*attachToRoute\s*}\s*from 'effector-refetch'/);
  });

  it('freshChain rewrites too, with a note about the freshness gate', () => {
    const out = run(`
import { chainRoute } from 'atomic-router';
import { freshChain } from '@farfetched/atomic-router';
import { createQuery } from '@farfetched/core';
const q = createQuery({ effect: fx });
chainRoute({ route: r, ...freshChain(q) });
`);
    expect(out).toContain('attachToRoute({ route: r, query: q });');
    expect(out).toContain('pair the query with cache({ staleAfter })');
  });

  it('annotates a USED chained route instead of rewriting (gating semantics differ)', () => {
    const out = run(`
import { chainRoute } from 'atomic-router';
import { startChain } from '@farfetched/atomic-router';
import { createQuery } from '@farfetched/core';
const q = createQuery({ effect: fx });
const loadedRoute = chainRoute({ route: postRoute, ...startChain(q) });
`);
    // the chained call survives, with a TODO explaining the difference
    expect(out).toContain('const loadedRoute = chainRoute({ route: postRoute, ...startChain(q) });');
    expect(out).toContain('gates the route on the query settling');
    // imports stay (still referenced), the farfetched router import gets a pointer
    expect(out).toContain(`from 'atomic-router'`);
    expect(out).toContain('left-over @farfetched/atomic-router usage');
  });

  it('rewrites the applyBarrier object form to positional and warns on Time strings', () => {
    const out = run(`
import { createQuery, cache, applyBarrier } from '@farfetched/core';
const q = createQuery({ effect: fx });
cache(q, { staleAfter: '5min' });
applyBarrier(q, { barrier: authBarrier });
`);
    expect(out).toContain('applyBarrier(q, authBarrier)');
    expect(out).toContain("Time strings ('5min') must become numbers");
    expect(out).toContain("cache: { staleAfter: '5min' }"); // folded, but flagged above
  });
});

describe('barriers and operator bindings', () => {
  const model = `
import { createEffect, createStore } from 'effector';
import { createQuery as make, createBarrier, applyBarrier as gate, retry as again, timeout as limit } from '@farfetched/core';
const $unauthorized = createStore(true);
const auth = createBarrier({ active: $unauthorized });
export const query = make({ effect: createEffect(async (id: number) => id) });
again(query, { times: 2 });
limit(query, { after: 5000 });
gate(query, { barrier: auth });
`;
  const external = `
import { query } from './model';
import { timeout as limit, applyBarrier, createBarrier } from '@farfetched/core';
const after = 3000;
limit(query, { after });
applyBarrier(query, { barrier: createBarrier({ active: true }) });
export const operators = { limit };
`;

  const lateOptions = `
import { createQuery, retry as again, cache as memo, concurrency as plan } from '@farfetched/core';
const q = createQuery({ handler: (id: number) => id });
const times = 2;
again(q, { times });
const ttl = 100;
memo(q, { staleAfter: ttl });
const policy = 'TAKE_LATEST' as const;
plan(q, { strategy: policy });
`;

  it('preserves late reads and imported aliases for both migration paths', () => {
    const expected = lateOptions.replace('@farfetched/core', 'effector-refetch');
    expect(run(lateOptions)).toBe(expected);
    expect(run(expected)).toBe(expected);
  });

  it('keeps later calls in order per operator and per query', () => {
    const out =
      run(`import { createQuery, retry, retry as again, cache, concurrency, timeout } from '@farfetched/core';
const q = createQuery({ effect: fx });
const other = createQuery({ effect: fx });
const settings = readSettings();
again(q, settings);
retry(q, { times: 3 });
cache(q, { ...settings.cache });
cache(q);
concurrency(q, { strategy: 'TAKE_FIRST', key: settings.key });
concurrency(q, { strategy: 'TAKE_LATEST' });
retry(other, { times: 4 });
timeout(q, { after: 500 });`);
    expect(out).toContain('again(q, settings);\nretry(q, { times: 3 });');
    expect(out).toContain('cache(q, { ...settings.cache });\ncache(q);');
    expect(out).toContain(`concurrency(q, { strategy: 'TAKE_FIRST', key: settings.key });
concurrency(q, { strategy: 'TAKE_LATEST' });`);
    expect(out).toContain('retry: { times: 4 }');
    expect(out).toContain('timeout: 500');
  });

  it('preserves side effects in operator arguments and existing config settings', () => {
    const code = `import { createMutation, createQuery, retry, concurrency, cache } from 'effector-refetch';
const m = createMutation({ effect: fx, retry: budget() });
retry(m, { times: 3 });
const q = createQuery({ effect: fx });
cache(q, { staleAfter: nextDuration() });
retry(q, { times: state.budget });
concurrency(q, { strategy: chooseStrategy() });`;
    expect(run(code)).toBe(code);
  });

  it('does not erase a lane key or move an override ahead of a config spread', () => {
    const out = run(`import { createQuery, concurrency, retry } from 'effector-refetch';
const q = createQuery({ effect: fx, retry: 1, ...settings });
retry(q, 3);
concurrency(q, { strategy: 'TAKE_FIRST', key: (p) => p.id });
concurrency(q, { strategy: 'TAKE_LATEST' });`);
    expect(out).toContain('retry: 1, ...settings');
    expect(out).toContain('retry(q, 3);');
    expect(out).toContain("concurrency: { strategy: 'TAKE_FIRST', key: (p) => p.id }");
    expect(out).toContain("concurrency(q, { strategy: 'TAKE_LATEST' });");
  });

  it('keeps warnings when a dynamic setting also contains a legacy time string', () => {
    const out = run(`import { createQuery, cache } from '@farfetched/core';
const q = createQuery({ effect: fx });
cache(q, { staleAfter: '5min', key });`);
    expect(out).toContain("cache(q, { staleAfter: '5min', key });");
    expect(out.match(/Time strings/g)).toHaveLength(1);
  });

  it('keeps active stores and folds imported aliases into the matching factory', () => {
    const out = run(model);
    expect(out).not.toContain('TODO');
    expect(out).toContain('createBarrier({ active: $unauthorized })');
    expect(out).toContain('gate(query, auth)');
    expect(out).toContain('retry: { times: 2 }');
    expect(out).toContain('timeout: 5000');
    expect(out).not.toMatch(/as limit|as again/);
  });

  it('keeps the aliased import and unwraps a standalone timeout on an imported query', () => {
    const out = run(external);
    expect(out).toContain('timeout as limit');
    expect(out).toContain('limit(query, after)');
    expect(out).toContain('applyBarrier(query, createBarrier({ active: true }))');
    expect(out).not.toContain('TODO');
  });

  it('unwraps a cross-file timeout even when no local factory exists', () => {
    const out = run(`import { timeout } from '@farfetched/core';
import { query } from './model';
timeout(query, { after: 1200 });`);
    expect(out).toContain('timeout(query, 1200)');
    expect(out).toContain('import { timeout }');
  });

  it('preserves shorthand and exported operator bindings even after folding', () => {
    const out = run(`import { createQuery, retry as again, timeout as limit } from '@farfetched/core';
const q = createQuery({ effect: fx });
again(q, { times: 2 });
limit(q, { after: 42 });
export const ops = { again };
export { limit as setLimit };`);
    expect(out).toContain('retry as again');
    expect(out).toContain('timeout as limit');
    expect(out).toContain('timeout: 42');
    expect(out).toContain('retry: { times: 2 }');
  });

  it('leaves unrelated names and shadowed aliases alone', () => {
    const out = run(`import { createQuery, timeout as limit, applyBarrier as gate } from '@farfetched/core';
import { timeout } from './other';
const q = createQuery({ effect: fx });
timeout(q, { after: 40 });
function configure(limit, gate) { limit(q, { after: 30 }); gate(q, { barrier: auth }); }
export function init() { limit(q, { after: 20 }); gate(q, { barrier: auth }); }`);
    expect(out).toContain('timeout(q, { after: 40 })');
    expect(out).toContain('limit(q, { after: 30 }); gate(q, { barrier: auth })');
    expect(out).toContain('limit(q, 20); gate(q, auth)');
    expect(out).toContain('timeout as limit');
  });

  it('flags unsupported options without dropping them or duplicating notes', () => {
    const out =
      run(`import { createQuery, timeout as limit, applyBarrier as gate, createBarrier } from '@farfetched/core';
const q = createQuery({ effect: fx });
const auth = createBarrier({ active: $blocked, activateOn: event });
limit(q, { after: 10, ...extras });
limit(remote, { after: '5min' });
gate(q, { barrier: auth, extra: true });`);
    expect(out).toContain('limit(q, { after: 10, ...extras })');
    expect(out).toContain('gate(q, { barrier: auth, extra: true })');
    expect(out).toContain('timeout');
    expect(out).toContain("Time strings ('5min')");
    expect(out.match(/TODO\(effector-refetch-codemod\)/g)).toHaveLength(4);
  });

  it('also flags incompatible aliased operators on imported queries', () => {
    const out = run(`import { retry as again, concurrency as plan } from '@farfetched/core';
import { query } from './model';
again(query, { times: 3, otherwise: onFailure });
plan(query, { strategy, abortAll });`);
    expect(out).toContain("retry 'otherwise' has no equivalent");
    expect(out).toContain("'abortAll' has no inline equivalent");
    expect(out).toContain('retry as again');
    expect(out).toContain('concurrency as plan');
  });

  it('keeps standalone timeout order when a duration is declared after the query', () => {
    const out = run(`import { createQuery, timeout as limit } from '@farfetched/core';
const q = createQuery({ effect: fx });
const after = 10;
limit(q, { after });
limit(q, { after: 30 });`);
    expect(out).toContain('limit(q, after);\nlimit(q, 30);');
    expect(out).not.toContain('TODO');
  });

  it('requests manual review for opaque wrappers and unsupported sourced forms', () => {
    const out = run(`import { timeout as limit, applyBarrier, createBarrier } from '@farfetched/core';
limit(q, options);
limit(q, { after: { source: $duration, fn: toMs } });
applyBarrier(q, barrierOptions);
const auth = createBarrier({ active: { source: $user, fn: isAnonymous } });`);
    expect(out).toContain('limit(q, options)');
    expect(out).toContain('limit(q, { after: { source: $duration, fn: toMs } })');
    expect(out.match(/TODO\(effector-refetch-codemod\)/g)).toHaveLength(4);
  });

  it('typechecks the migrated modules together against the current public exports', () => {
    const project = migrationProject();
    project.createSourceFile('test/migration/formats.ts', run(responseFormats));
    project.createSourceFile('test/migration/predicate.ts', run(legacyResponse));
    project.createSourceFile('test/migration/late-options.ts', run(lateOptions));
    project.createSourceFile('test/migration/model.ts', run(model));
    project.createSourceFile('test/migration/external.ts', run(external));
    expect(project.formatDiagnosticsWithColorAndContext(project.getPreEmitDiagnostics())).toBe('');
  }, 15_000);
});

describe('effector-refetch engine access upgrades', () => {
  const model = `import { createQuery as make, createMutation, createQueryFactory } from 'effector-refetch';
export const q = make({ handler: (id: number) => id });
const m = createMutation({ handler: (id: number) => id });
const api = createQueryFactory();
const other = api.createQuery({ handler: (id: number) => id });
q.__.setRetry({ times: 2, delay: () => 0, filter: () => true, suppress: false });
q.__.setTimeout(200);
q.__.setData(1);
q.__.updateData(previous => (previous ?? 0) + 1);
export const units = [m.__.effect, m.__.inspect, q.__.inspect, other.__.setData, q.__.updateData];`;

  it('moves event references and translates resolved retry settings', () => {
    const out = run(model);
    expect(out).not.toContain('.__.');
    expect(out).toContain('suppressIntermediateErrors: false');
    expect(out).toContain('q.setData(1)');
    expect(out).toContain('q.updateData(previous');
    expect(out).toContain('[m.effect, m.inspect, q.inspect, other.setData, q.updateData]');
    expect(out).not.toContain('TODO');
  });

  it('keeps configuration calls in order and avoids name collisions', () => {
    const out = run(`import { createQuery, timeout as limit } from 'effector-refetch';
const q = createQuery({ handler: () => 1 });
const refetch = 1;
const timeout = 2;
q.start();
q.__.setTimeout(timeout);
limit(q, 900);
q.__.setDebounce(20);
q.__.setStrategy('TAKE_LATEST');
q.__.setLaneKey(null);
q.__.setBarrier(null);
const suppress = true;
q.__.setRetry({ times: 3, delay: () => 0, filter: () => true, suppress });`);
    expect(out).toContain('import * as refetch2');
    expect(out).toContain('q.start();\nrefetch2.timeout(q, timeout);\nlimit(q, 900);');
    expect(out).toContain('refetch2.debounce(q, 20)');
    expect(out).toContain("refetch2.concurrency(q, { strategy: 'TAKE_LATEST' })");
    expect(out).toContain('refetch2.concurrency(q, { key: null })');
    expect(out).toContain('refetch2.applyBarrier(q, null)');
    expect(out).toContain('suppressIntermediateErrors: suppress');
  });

  it('flags ambiguous settings and captured setters once without dropping arguments', () => {
    const out = run(`import { createQuery } from 'effector-refetch';
const q = createQuery({ handler: () => 1 });
q.__.setRetry(settings);
q.__.setRetry({ ...settings, suppress: false });
q.__.setCache(makeCache());
q.__.setValidate(check);
const configure = q.__.setTimeout;
const result = q.__.setDebounce(100);`);
    expect(out.match(/TODO\(effector-refetch-codemod\)/g)).toHaveLength(6);
    expect(out).toContain('q.__.setCache(makeCache())');
    expect(out).toContain('q.__.setRetry({ ...settings, suppress: false })');
    expect(out).toContain('const result = q.__.setDebounce(100)');
    expect(out).not.toContain('import *');
  });

  it('leaves other factories, shadowed locals and infinite queries alone', () => {
    const code = `import { createQuery as make, createInfiniteQuery } from 'effector-refetch';
import { createQuery } from './other';
const q = make({ effect: fx });
function read(q) { q.__.setTimeout(1); return q.__.effect; }
const x = createQuery({ effect: fx });
const feed = createInfiniteQuery({ effect: fx });
feed.__.setData([]);
x.__.setTimeout(300);
export const units = [x.__.effect, q.__.runFx, q.__.purgeFx];`;
    expect(run(code)).toBe(code);
  });

  it('resolves destructured factory methods and namespace imports', () => {
    const out = run(`import * as api from 'effector-refetch';
import { createQueryFactory as group } from 'effector-refetch';
const { createQuery: read, createMutation: write } = group();
const q = read({ effect: fx });
const m = write({ effect: saveFx });
const json = api.createJsonQuery({ request });
export const units = [q.__.setData, m.__.effect, json.__.inspect];`);
    expect(out).toContain('[q.setData, m.effect, json.inspect]');
  });

  it('flags indirect engine access and avoids rewriting unknown engine members', () => {
    const out = run(`import { createQuery } from 'effector-refetch';
const q = createQuery({ handler: () => 1 });
const { setDebounce } = q.__;
const engine = q.__;
q.__['setTimeout'](200);
q.__.runFx.watch(track);`);
    expect(out.match(/TODO\(effector-refetch-codemod\)/g)).toHaveLength(3);
    expect(out).toContain('q.__.runFx.watch(track)');
  });

  it('annotates a removed setter inside a migrated retry callback once', () => {
    const out = run(`import { createQuery } from 'effector-refetch';
const q = createQuery({ handler: () => 1 });
q.__.setRetry({
  times: 2,
  delay: () => { q.__.setValidate(config); return 0; },
  filter: () => true,
  suppress: true,
});`);
    expect(out).toContain('suppressIntermediateErrors: true');
    expect(out).toContain('q.__.setValidate(config)');
    expect(out.match(/TODO\(effector-refetch-codemod\)/g)).toHaveLength(1);
  });

  it('resolves cross-file aliases without a local package import and compiles the result', () => {
    const project = migrationProject();
    const source = project.createSourceFile('test/migration/model.ts', model);
    const external = project.createSourceFile(
      'test/migration/use.ts',
      `import { q as user } from './model';
user.__.setTimeout(100);
export const write = user.__.setData;
export const load = user.__.effect;`,
    );
    for (const file of [external, source]) {
      expect(transformSourceFile(file)).toBe(true);
      const output = file.getFullText();
      expect(output).not.toContain('.__.');
      expect(transformSourceFile(file)).toBe(false);
      expect(file.getFullText()).toBe(output);
    }
    expect(project.formatDiagnosticsWithColorAndContext(project.getPreEmitDiagnostics())).toBe('');
  }, 15_000);
});
