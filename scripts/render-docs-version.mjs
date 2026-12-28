// Executed inside each checkout after its own API and text generators run.
import { build } from 'vitepress';

const [current, ...tags] = process.argv.slice(2);
const archived = current !== 'main';
const repo = 'https://github.com/Olovyannikov/effector-refetch';

await build('docs', {
  onAfterConfigResolve({ site }) {
    site.head.push(['meta', { name: 'docs-version', content: current }]);
    for (const [locale, prefix] of [
      ['root', ''],
      ['ru', 'ru/'],
    ]) {
      const theme = site.locales[locale].themeConfig;
      // VitePress prefixes links with the current site's base. Load a fresh
      // document when changing versions so the router uses the right chunks.
      const items = ['main', ...tags]
        .filter((tag) => tag !== current)
        .map((tag) => ({
          text: tag,
          link: (archived ? '/../' : '/') + (tag === 'main' ? '' : tag + '/') + prefix,
          target: '_self',
        }));
      theme.nav.push({ text: current, items });
      if (archived) {
        theme.editLink = {
          pattern: `${repo}/blob/${current}/docs/:path`,
          text: locale === 'ru' ? 'Исходник на GitHub' : 'View source on GitHub',
        };
        for (const item of theme.nav) {
          if (item.link) item.link = item.link.replace(repo + '/blob/main/', repo + '/blob/' + current + '/');
        }
      }
    }
  },
});
