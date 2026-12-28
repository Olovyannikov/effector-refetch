import { SyntaxKind } from 'ts-morph';
import { writeFileSync } from 'node:fs';
import { relative, sep } from 'node:path';
import { publicApi } from './public-api.mjs';

const REPO = 'https://github.com/Olovyannikov/effector-refetch/blob/main';
const cwd = process.cwd();

const { entries } = publicApi();

const kindOf = (d) => {
  switch (d.getKind()) {
    case SyntaxKind.FunctionDeclaration:
      return 'function';
    case SyntaxKind.ClassDeclaration:
      return 'class';
    case SyntaxKind.InterfaceDeclaration:
      return 'interface';
    case SyntaxKind.TypeAliasDeclaration:
      return 'type';
    case SyntaxKind.EnumDeclaration:
      return 'enum';
    case SyntaxKind.VariableDeclaration:
      return 'const';
    default:
      return 'value';
  }
};

const trunc = (s, n = 100) => {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length > n ? `${flat.slice(0, n)}…` : flat;
};

/** A compact one-line signature for callables; empty for plain types. */
const signatureOf = (name, decl) => {
  const calls = decl.getType().getCallSignatures();
  if (!calls.length) return '';
  // Prefer a callable API over a leading inference-only overload.
  const c =
    calls.find((call) => !call.getReturnType().isNever() && !call.getReturnType().isUnknown()) ?? calls[0];
  const params = c
    .getParameters()
    .map((p) => p.getValueDeclaration()?.getNameNode?.()?.getText() ?? p.getName())
    .join(', ')
    .replace(/\s+/g, ' ');
  const ret = trunc(c.getReturnType().getText(decl), 80);
  return `${name}(${params}): ${ret}`;
};

const sourceLink = (decl) => {
  const rel = relative(cwd, decl.getSourceFile().getFilePath()).split(sep).join('/');
  return `${REPO}/${rel}#L${decl.getStartLineNumber()}`;
};

const order = { function: 0, const: 1, class: 2, type: 3, interface: 3, enum: 3, value: 4 };

const sections = entries.map(({ name: specifier, source }) => {
  const rows = [];
  for (const [name, [decl]] of source.getExportedDeclarations()) {
    if (!decl) throw new Error(`Missing declaration for ${specifier} / ${name}`);
    const kind = kindOf(decl);
    const sig = signatureOf(name, decl).replaceAll('|', '\\|');
    const exp = `[\`${name}\`](${sourceLink(decl)})`;
    rows.push({ name, kind, line: `| ${exp} | ${kind} | ${sig ? '`' + sig + '`' : ''} |` });
  }
  rows.sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9) || a.name.localeCompare(b.name));
  return { specifier, rows };
});

function writeReference(file, intro, headings) {
  let out = intro;
  for (const { specifier, rows } of sections) {
    out += `\n## \`${specifier}\`\n\n${headings}\n| --- | --- | --- |\n`;
    for (const row of rows) out += row.line + '\n';
  }
  writeFileSync(file, out);
}

writeReference(
  'docs/api/reference.md',
  `# API reference

Each section lists the exports available from one import path. Select a name to open its source. Signatures show one overload and may abbreviate long return types.

See the [API guide](/api/queries) and [recipes](/recipes/ssr-and-testing) for usage examples.
`,
  '| Export | Kind | Signature |',
);

writeReference(
  'docs/ru/api/reference.md',
  `# Справочник API

Заголовок каждого раздела указывает путь импорта. По имени экспорта можно перейти к исходному коду. В таблице показана одна перегрузка функции, длинные типы результата могут быть сокращены.

Примеры использования есть в [руководстве по API](/ru/api/queries) и [рецептах](/ru/recipes/ssr-and-testing).
`,
  '| Экспорт | Вид | Сигнатура |',
);

const total = sections.reduce((n, section) => n + section.rows.length, 0);
console.log(
  `gen-api: wrote English and Russian references (${total} exports across ${sections.length} entry points)`,
);
