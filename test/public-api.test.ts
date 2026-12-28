import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
