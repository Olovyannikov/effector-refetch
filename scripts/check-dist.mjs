// Compare exported names, including the distinction between type-only and runtime exports.
// Signature compatibility is checked separately by the TypeScript consumer fixtures.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ts } from 'ts-morph';
import { publicApi } from './public-api.mjs';

const require = createRequire(import.meta.url);
const { entries, project } = publicApi();
const errors = [];

function exportsOf(file) {
  const names = new Set();
  const checker = project.getTypeChecker().compilerObject;
  for (const symbol of file.getExportSymbols()) {
    const target = symbol.getAliasedSymbol() ?? symbol;
    const name = symbol.getName();
    // A class re-exported with `export type` is only available as a type.
    const typeOnly = checker.getTypeOnlyAliasDeclaration(symbol.compilerSymbol);
    if (typeOnly || target.getFlags() & ts.SymbolFlags.Type) names.add('type ' + name);
    if (!typeOnly && target.getFlags() & ts.SymbolFlags.Value) names.add('value ' + name);
  }
  return names;
}

function compare(label, expected, actual) {
  for (const name of expected) if (!actual.has(name)) errors.push(`${label}: missing ${name}`);
  for (const name of actual) if (!expected.has(name)) errors.push(`${label}: unexpected ${name}`);
}

for (const { name, source, targets } of entries) {
  const expected = exportsOf(source);
  if (!expected.size) throw new Error(`No source exports for ${name}`);
  const values = new Set([...expected].filter((key) => key.startsWith('value ')));
  for (const mode of ['import', 'require']) {
    const { types, default: js } = targets[mode];
    const declaration = project.addSourceFileAtPathIfExists(types);
    if (!declaration) errors.push(`${name}: missing ${types}`);
    else compare(`${name} ${types}`, expected, exportsOf(declaration));

    const file = resolve(js);
    if (!existsSync(file)) {
      errors.push(`${name}: missing ${js}`);
      continue;
    }
    const runtime = mode === 'import' ? await import(pathToFileURL(file).href) : require(file);
    compare(`${name} ${js}`, values, new Set(Object.keys(runtime).map((key) => 'value ' + key)));
  }
}

if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`check-dist: verified declarations and runtime exports across ${entries.length} entry points.`);
}
