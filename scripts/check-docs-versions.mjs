import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const dist = 'docs/.vitepress/dist';
const read = (file) => readFileSync(file, 'utf8');
const versions = JSON.parse(read('scripts/docs-versions.json'));
const root = process.env.DOCS_BASE || '/effector-refetch/';

const tags = [...Object.keys(versions), 'main'];
for (const tag of tags) {
  const folder = tag === 'main' ? '' : tag + '/';
  const base = root + folder;
  const dir = join(dist, folder);
  for (const locale of ['', 'ru/']) {
    const chunks = join(dir, 'assets/chunks');
    const index = readdirSync(chunks).find((name) =>
      name.startsWith('@localSearchIndex' + (locale ? 'ru' : 'root') + '.'),
    );
    assert.ok(
      index && read(join(chunks, index)).includes(base + locale + 'api/queries#'),
      'Missing search index for ' + base + locale,
    );

    for (const page of ['index.html', 'guide/getting-started.html', 'api/queries.html']) {
      const file = join(dir, locale, page);
      const html = read(file);
      assert.ok(html.includes(`<html lang="${locale ? 'ru' : 'en'}"`), file);
      assert.ok(html.includes(`name="docs-version" content="${tag}"`), file);
      assert.ok(html.includes(`href="${base}${locale}guide/introduction"`), file);
      // Version changes must go through a new document rather than the current SPA router.
      const destinations = [...html.matchAll(/<a [^>]*href="([^"]+)"[^>]*target="_self"/g)].map(
        ([, href]) => new URL(href, 'https://docs.example').pathname,
      );
      for (const other of tags) {
        if (other === tag) continue;
        const target = root + (other === 'main' ? '' : other + '/') + locale;
        assert.ok(destinations.includes(target), `Missing link from ${file} to ${target}`);
      }
      const assets = [...html.matchAll(/<(?:script|link) [^>]*?(?:href|src)="(\/[^"]+)"/g)];
      assert.ok(assets.length > 0, file);
      for (const [, url] of assets) {
        assert.ok(url.startsWith(base), `${file} links outside ${base}: ${url}`);
        assert.ok(existsSync(join(dist, url.slice(root.length))), url);
      }
    }
  }
  const canonical = 'https://olovyannikov.github.io/effector-refetch/' + folder;
  assert.ok(read(join(dir, 'llms.txt')).includes(canonical + 'llms-full.txt'), tag);
  assert.ok(read(join(dir, 'llms-full.txt')).includes(canonical + 'api/queries.html'), tag);
  const api = read(join(dir, 'api/reference.html'));
  assert.ok(api.includes('/effector-refetch/blob/' + tag + '/src/'), tag);
  if (tag === 'v0.27.0') assert.ok(!api.includes('$queryServer'), 'Unreleased API in v0.27.0');
  console.log(`Verified ${tag} at ${base} in English and Russian`);
}
