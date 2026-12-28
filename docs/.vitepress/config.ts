import { defineConfig } from 'vitepress';
import { transformerTwoslash } from '@shikijs/vitepress-twoslash';
import { fileURLToPath } from 'node:url';

// Resolve `import … from 'effector-refetch'` (and subpaths) in `ts twoslash`
// snippets against the local source, so type-checked examples match the build.
const src = fileURLToPath(new URL('../../src', import.meta.url));
const twoslashPaths = {
  'effector-refetch': [`${src}/index.ts`],
  'effector-refetch/react': [`${src}/react.ts`],
  'effector-refetch/vue': [`${src}/vue.ts`],
  'effector-refetch/solid': [`${src}/solid.ts`],
};

const enSidebar = {
  '/guide/': [
    {
      text: 'Guide',
      items: [
        { text: 'Introduction', link: '/guide/introduction' },
        { text: 'Getting started', link: '/guide/getting-started' },
        { text: 'Core concepts', link: '/guide/concepts' },
        { text: 'vs. farfetched', link: '/guide/vs-farfetched' },
        { text: 'Migration', link: '/guide/migration' },
        { text: 'LLMs & AI agents', link: '/guide/llms' },
        { text: 'Local development', link: '/guide/contributing' },
        { text: 'Cache benchmarks', link: '/guide/cache-benchmarks' },
        { text: 'Concurrent query benchmarks', link: '/guide/concurrency-benchmarks' },
      ],
    },
  ],
  '/api/': [
    {
      text: 'Queries',
      items: [
        { text: 'createQuery', link: '/api/queries' },
        { text: 'Operators (retry / cache / concurrency / timeout / keepFresh)', link: '/api/operators' },
        { text: 'connectQuery', link: '/api/queries#connectquery' },
        { text: 'createInfiniteQuery', link: '/api/pagination#createinfinitequery' },
        { text: 'combineQueries', link: '/api/pagination#combinequeries-parallel-queries' },
      ],
    },
    {
      text: 'Mutations',
      items: [
        { text: 'createMutation', link: '/api/mutations#createmutation' },
        { text: 'invalidate', link: '/api/mutations#invalidate' },
        { text: 'update / optimisticUpdate', link: '/api/mutations#update' },
      ],
    },
    {
      text: 'HTTP & validation',
      items: [
        { text: 'createRequestFx', link: '/api/http#createrequestfx' },
        { text: 'createJsonQuery', link: '/api/http#createjsonquery' },
        { text: 'createJsonMutation', link: '/api/http#createjsonmutation' },
        { text: 'createJsonRequestFx', link: '/api/http#createjsonrequestfx' },
        { text: 'Validation (contracts)', link: '/api/http#validation-contracts' },
      ],
    },
    {
      text: 'Bindings & tooling',
      items: [
        { text: 'useQuery (React / Vue / Solid)', link: '/api/bindings' },
        { text: 'useSuspenseQuery', link: '/api/bindings#suspense-react' },
        { text: 'Devtools', link: '/api/devtools' },
        { text: 'Introspection', link: '/api/introspection' },
        { text: 'API reference (generated)', link: '/api/reference' },
      ],
    },
  ],
  '/recipes/': [
    {
      text: 'Fetching & caching',
      items: [
        { text: 'SSR & testing', link: '/recipes/ssr-and-testing' },
        { text: 'Auto-refetch & polling', link: '/recipes/auto-refetch' },
        { text: 'Dependent queries', link: '/recipes/dependent-queries' },
        { text: 'Infinite query (live demo)', link: '/recipes/infinite-query' },
        { text: 'Offset pagination', link: '/recipes/offset-pagination' },
        { text: 'Selecting slices', link: '/recipes/select' },
        { text: 'Error handling', link: '/recipes/error-handling' },
        { text: 'Cancelling requests', link: '/recipes/cancellation' },
      ],
    },
    {
      text: 'Mutations & lists',
      items: [
        { text: 'Optimistic updates', link: '/recipes/optimistic' },
        { text: 'List updates', link: '/recipes/list-updates' },
      ],
    },
    {
      text: 'Architecture',
      items: [
        { text: 'Shared defaults (factory)', link: '/recipes/defaults' },
        { text: 'Groups & cache access', link: '/recipes/groups-and-cache' },
        { text: 'Shared request factory', link: '/recipes/shared-factory' },
        { text: 'Auth & barrier', link: '/recipes/auth-barrier' },
        { text: 'Circuit breaker', link: '/recipes/circuit-breaker' },
      ],
    },
    {
      text: 'Integrations',
      items: [
        { text: 'Streaming (SSE & WS)', link: '/recipes/streaming' },
        { text: 'File uploads (FormData)', link: '/recipes/file-uploads' },
        { text: 'GraphQL', link: '/recipes/graphql' },
        { text: 'OpenAPI codegen (hey-api)', link: '/recipes/openapi' },
        { text: 'TanStack & Apollo interop', link: '/recipes/interop' },
        { text: 'Vite (SPA)', link: '/recipes/vite' },
        { text: 'Next.js (App Router)', link: '/recipes/nextjs' },
        { text: 'TanStack Start', link: '/recipes/tanstack-start' },
        { text: 'Vike', link: '/recipes/vike' },
        { text: 'Router & loaders', link: '/recipes/router' },
        { text: 'Inspector & logging', link: '/recipes/inspector' },
      ],
    },
  ],
};

const ruSidebar = {
  '/ru/guide/': [
    {
      text: 'Руководство',
      items: [
        { text: 'Введение', link: '/ru/guide/introduction' },
        { text: 'Быстрый старт', link: '/ru/guide/getting-started' },
        { text: 'Основные идеи', link: '/ru/guide/concepts' },
        { text: 'Сравнение с farfetched', link: '/ru/guide/vs-farfetched' },
        { text: 'Миграция', link: '/ru/guide/migration' },
        { text: 'LLM и AI-агенты', link: '/ru/guide/llms' },
        { text: 'Локальная разработка', link: '/ru/guide/contributing' },
        { text: 'Бенчмарки кэша', link: '/ru/guide/cache-benchmarks' },
        { text: 'Параллельные запросы', link: '/ru/guide/concurrency-benchmarks' },
      ],
    },
  ],
  '/ru/api/': [
    {
      text: 'Запросы',
      items: [
        { text: 'createQuery', link: '/ru/api/queries' },
        { text: 'Операторы (retry / cache / concurrency / timeout / keepFresh)', link: '/ru/api/operators' },
        { text: 'connectQuery', link: '/ru/api/queries#connectquery' },
        { text: 'createInfiniteQuery', link: '/ru/api/pagination#createinfinitequery' },
        { text: 'combineQueries', link: '/ru/api/pagination#combinequeries-параллельные-запросы' },
      ],
    },
    {
      text: 'Мутации',
      items: [
        { text: 'createMutation', link: '/ru/api/mutations#createmutation' },
        { text: 'invalidate', link: '/ru/api/mutations#invalidate' },
        { text: 'update / optimisticUpdate', link: '/ru/api/mutations#update' },
      ],
    },
    {
      text: 'HTTP и валидация',
      items: [
        { text: 'createRequestFx', link: '/ru/api/http#createrequestfx' },
        { text: 'createJsonQuery', link: '/ru/api/http#createjsonquery' },
        { text: 'createJsonMutation', link: '/ru/api/http#createjsonmutation' },
        { text: 'createJsonRequestFx', link: '/ru/api/http#createjsonrequestfx' },
        { text: 'Валидация (контракты)', link: '/ru/api/http' },
      ],
    },
    {
      text: 'Биндинги и инструменты',
      items: [
        { text: 'useQuery (React / Vue / Solid)', link: '/ru/api/bindings' },
        { text: 'useSuspenseQuery', link: '/ru/api/bindings#suspense-react' },
        { text: 'Devtools', link: '/ru/api/devtools' },
        { text: 'Интроспекция', link: '/ru/api/introspection' },
        { text: 'Справочник API', link: '/ru/api/reference' },
      ],
    },
  ],
  '/ru/recipes/': [
    {
      text: 'Загрузка и кэш',
      items: [
        { text: 'SSR и тесты', link: '/ru/recipes/ssr-and-testing' },
        { text: 'Авто-рефетч и поллинг', link: '/ru/recipes/auto-refetch' },
        { text: 'Зависимые запросы', link: '/ru/recipes/dependent-queries' },
        { text: 'Infinite query (живое демо)', link: '/ru/recipes/infinite-query' },
        { text: 'Offset-пагинация', link: '/ru/recipes/offset-pagination' },
        { text: 'Выбор срезов (select)', link: '/ru/recipes/select' },
        { text: 'Обработка ошибок', link: '/ru/recipes/error-handling' },
        { text: 'Отмена запросов', link: '/ru/recipes/cancellation' },
      ],
    },
    {
      text: 'Мутации и списки',
      items: [
        { text: 'Оптимистичные апдейты', link: '/ru/recipes/optimistic' },
        { text: 'Апдейты списков', link: '/ru/recipes/list-updates' },
      ],
    },
    {
      text: 'Архитектура',
      items: [
        { text: 'Общие дефолты (фабрика)', link: '/ru/recipes/defaults' },
        { text: 'Группы и кэш', link: '/ru/recipes/groups-and-cache' },
        { text: 'Общая фабрика запросов', link: '/ru/recipes/shared-factory' },
        { text: 'Авторизация и barrier', link: '/ru/recipes/auth-barrier' },
        { text: 'Circuit breaker', link: '/ru/recipes/circuit-breaker' },
      ],
    },
    {
      text: 'Интеграции',
      items: [
        { text: 'Стриминг (SSE и WS)', link: '/ru/recipes/streaming' },
        { text: 'Загрузка файлов (FormData)', link: '/ru/recipes/file-uploads' },
        { text: 'GraphQL', link: '/ru/recipes/graphql' },
        { text: 'Кодогенерация из OpenAPI (hey-api)', link: '/ru/recipes/openapi' },
        { text: 'Интеграция с TanStack и Apollo', link: '/ru/recipes/interop' },
        { text: 'Vite (SPA)', link: '/ru/recipes/vite' },
        { text: 'Next.js (App Router)', link: '/ru/recipes/nextjs' },
        { text: 'TanStack Start', link: '/ru/recipes/tanstack-start' },
        { text: 'Vike', link: '/ru/recipes/vike' },
        { text: 'Роутер и loaders', link: '/ru/recipes/router' },
        { text: 'Инспектор и логи', link: '/ru/recipes/inspector' },
      ],
    },
  ],
};

// Overridable for per-PR previews (gh-pages subfolder): the preview workflow
// sets DOCS_BASE=/effector-refetch/pr-preview/pr-N/ so assets resolve correctly.
const base = process.env.DOCS_BASE || '/effector-refetch/';

export default defineConfig({
  title: 'effector-refetch',
  description: 'Friendly query layer for effector, built on real effects',
  base,
  // base-aware so the icon resolves under per-PR preview subfolders too
  head: [['link', { rel: 'icon', type: 'image/svg+xml', href: `${base}favicon.svg` }]],
  lastUpdated: true,
  cleanUrls: true,
  // Live examples import the public entry and must work before dist exists.
  vite: {
    resolve: { alias: [{ find: /^effector-refetch$/, replacement: `${src}/index.ts` }] },
  },
  markdown: {
    // Only fenced blocks tagged ```ts twoslash``` are type-checked; the rest stay plain.
    codeTransformers: [
      transformerTwoslash({
        twoslashOptions: {
          // Default target is ESNext (Promise/async available); no `lib` override
          // (which broke resolution), so twoslashed snippets avoid DOM-only globals.
          compilerOptions: { paths: twoslashPaths },
        },
      }),
    ],
  },
  themeConfig: {
    logo: '/logo.svg',
    socialLinks: [
      {
        // effector's comet, like on router.effector.dev
        icon: {
          svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><text x="12" y="19" font-size="17" text-anchor="middle">☄️</text></svg>',
        },
        link: 'https://effector.dev',
        ariaLabel: 'effector',
      },
      { icon: 'telegram', link: 'https://t.me/effector_ru', ariaLabel: 'effector telegram chat' },
      { icon: 'github', link: 'https://github.com/Olovyannikov/effector-refetch' },
    ],
    search: { provider: 'local' },
  },
  locales: {
    root: {
      label: 'English',
      lang: 'en',
      themeConfig: {
        nav: [
          { text: 'Guide', link: '/guide/introduction' },
          { text: 'API', link: '/api/queries' },
          { text: 'Recipes', link: '/recipes/ssr-and-testing' },
          { text: 'Roadmap', link: 'https://github.com/Olovyannikov/effector-refetch/blob/main/ROADMAP.md' },
        ],
        sidebar: enSidebar,
        editLink: {
          pattern: 'https://github.com/Olovyannikov/effector-refetch/edit/main/docs/:path',
        },
        footer: { message: 'MIT Licensed', copyright: '© 2026 Ilya Olovyannikov' },
      },
    },
    ru: {
      label: 'Русский',
      lang: 'ru',
      link: '/ru/',
      themeConfig: {
        nav: [
          { text: 'Руководство', link: '/ru/guide/introduction' },
          { text: 'API', link: '/ru/api/queries' },
          { text: 'Рецепты', link: '/ru/recipes/ssr-and-testing' },
          { text: 'Roadmap', link: 'https://github.com/Olovyannikov/effector-refetch/blob/main/ROADMAP.md' },
        ],
        sidebar: ruSidebar,
        editLink: {
          pattern: 'https://github.com/Olovyannikov/effector-refetch/edit/main/docs/:path',
          text: 'Редактировать эту страницу на GitHub',
        },
        docFooter: { prev: 'Назад', next: 'Далее' },
        outline: { label: 'На этой странице' },
        lastUpdatedText: 'Обновлено',
        returnToTopLabel: 'Наверх',
        sidebarMenuLabel: 'Меню',
        darkModeSwitchLabel: 'Тема',
        langMenuLabel: 'Сменить язык',
        footer: { message: 'Под лицензией MIT', copyright: '© 2026 Илья Оловянников' },
      },
    },
  },
});
