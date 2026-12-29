import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

it('checks declarations and runtime exports independently for every published path', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'refetch-api-'));
  const write = (file: string, text: string) => writeFileSync(join(cwd, file), text);
  try {
    const entry = {
      import: { types: './panel.d.ts', default: './panel.mjs' },
      require: { types: './panel.d.cts', default: './panel.cjs' },
    };
    write(
      'package.json',
      JSON.stringify({
        name: 'fixture',
        type: 'module',
        exports: {
          './nested/panel': entry,
          './missing': {
            import: { types: './missing.d.ts', default: './missing.mjs' },
            require: { types: './missing.d.cts', default: './missing.cjs' },
          },
        },
      }),
    );
    write(
      'tsconfig.json',
      JSON.stringify({
        compilerOptions: {
          paths: { 'fixture/nested/panel': ['./source.ts'], 'fixture/missing': ['./source.ts'] },
        },
      }),
    );
    write('model.ts', 'export class Model {}');
    write('source.ts', "export type { Model } from './model'; export const panel = 1;");
    write('panel.d.ts', 'export type Model = string; export type panel = number;');
    write('panel.d.cts', 'export declare const panel: number; export type Extra = string;');
    write('panel.mjs', 'export const unexpected = 1;');
    write('panel.cjs', 'exports.panel = 1; exports.Model = 2;');

    const result = spawnSync(process.execPath, [resolve('scripts/check-dist.mjs')], {
      cwd,
      encoding: 'utf8',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('fixture/nested/panel');
    expect(result.stderr).toContain('panel.d.ts: missing value panel');
    expect(result.stderr).toContain('panel.d.cts: missing type Model');
    expect(result.stderr).toContain('panel.d.cts: unexpected type Extra');
    expect(result.stderr).toContain('panel.mjs: missing value panel');
    expect(result.stderr).toContain('panel.mjs: unexpected value unexpected');
    expect(result.stderr).toContain('panel.cjs: unexpected value Model');
    expect(result.stderr).not.toContain('missing value Model');
    for (const ext of ['d.ts', 'd.cts', 'mjs', 'cjs']) {
      expect(result.stderr).toContain(`fixture/missing: missing ./missing.${ext}`);
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

it('reviews the rolled-up signatures and paths without silently accepting drift', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'refetch-signatures-'));
  const write = (file: string, text: string) => writeFileSync(join(cwd, file), text);
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [resolve('scripts/check-api.mjs'), ...args], { cwd, encoding: 'utf8' });
  const targets = { import: { types: './panel.d.ts' }, require: { types: './panel.d.cts' } };
  const manifest = (paths: string[]) =>
    write(
      'package.json',
      JSON.stringify({ name: 'fixture', exports: Object.fromEntries(paths.map((path) => [path, targets])) }),
    );
  const declaration = [
    'interface Options { readonly id?: string }',
    'export declare function panel(options?: Options): string;',
    'export declare function panel(options: number): number;',
  ];
  const both = (text: string) => {
    write('panel.d.ts', text);
    write('panel.d.cts', text);
  };
  try {
    mkdirSync(join(cwd, 'test'));
    const snapshot = () => readFileSync(join(cwd, 'test/public-api.md'), 'utf8');
    manifest(['./nested/panel', '.']);
    both(declaration.join('\n'));
    const update = run('--write');
    expect(update.status, update.stderr).toBe(0);
    const original = snapshot();
    expect(original).toContain('fixture/nested/panel');
    expect(original).toContain('readonly id?: string');

    manifest(['.', './nested/panel']);
    both('/** New docs */\r\n' + declaration.join('\r\n'));
    const unchanged = run();
    expect(unchanged.status, unchanged.stderr).toBe(0);

    for (const change of [
      declaration.join('\n').replace('options?', 'options'),
      declaration.join('\n').replace('id?', 'id'),
      [declaration[0], declaration[2], declaration[1]].join('\n'),
    ]) {
      both(change);
      const drift = run();
      expect(drift.status).toBe(1);
      expect(drift.stderr).toContain('pnpm api:update');
      expect(snapshot()).toBe(original);
    }

    both(declaration.join('\n'));
    manifest(['.']);
    expect(run().status).toBe(1);
    expect(snapshot()).toBe(original);

    write('panel.d.cts', declaration.join('\n').replace('id?', 'id'));
    for (const args of [[], ['--write']]) {
      const mismatch = run(...args);
      expect(mismatch.status).toBe(1);
      expect(mismatch.stderr).toContain('panel.d.cts');
      expect(snapshot()).toBe(original);
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}, 15000);
