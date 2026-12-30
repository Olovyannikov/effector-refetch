# Локальная разработка

Хотите дорабатывать сам **effector-refetch** (а не просто его использовать)? Вот как поднять репозиторий.

## Требования

- **Node ≥ 22.13** (требование закреплённого pnpm).
- **pnpm 11.5.1** — версия закреплена через `packageManager`. Проще всего через Corepack:

```bash
corepack enable
```

## Клонирование и установка

```bash
git clone https://github.com/Olovyannikov/effector-refetch.git
cd effector-refetch
pnpm install
```

## Скрипты

| скрипт                   | что делает                                                    |
| ------------------------ | ------------------------------------------------------------- |
| `pnpm build`             | Сборка библиотеки (`dist/`) — все точки входа + `.d.ts`       |
| `pnpm bench:cache`       | [Сравнение настроек кэша](/ru/guide/cache-benchmarks)         |
| `pnpm bench:concurrency` | [Параллельные запросы](/ru/guide/concurrency-benchmarks)      |
| `pnpm typecheck`         | `tsc --noEmit`                                                |
| `pnpm lint`              | ESLint (вкл. `eslint-plugin-effector`)                        |
| `pnpm format`            | Prettier (запись; `format:check` — только проверка)           |
| `pnpm test`              | Прогон тестов Vitest (`test:watch` — в watch-режиме)          |
| `pnpm test:coverage`     | Тесты с покрытием v8 (пороги обязательны)                     |
| `pnpm size`              | [Проверка размера бандла](#core-size)                         |
| `pnpm attw`              | Сборка + проверка публикуемых типов (`@arethetypeswrong/cli`) |
| `pnpm docs:dev`          | Запуск этой документации локально                             |
| `pnpm docs:build`        | Сборка доки (заодно проверка битых ссылок)                    |
| `pnpm docs:versions`     | Сборка и проверка [версий документации](#docs-versions)       |
| `pnpm changeset`         | Запись changeset для изменения (управляет релизами)           |

## Как внести изменение

1. Ветка от `main`.
2. Изменение с тестом (набор гоняется под `fork`/`allSettled` ради scope-безопасности).
3. Запустите проверки проекта и [проверьте собранный пакет](#packed-core).

   ```bash
   pnpm typecheck && pnpm typecheck:tsc && pnpm lint && pnpm format:check &&
     pnpm test:coverage && pnpm build && pnpm api:check &&
     node scripts/bench-store-cache.mjs --check &&
     node scripts/bench-concurrency.mjs --check &&
     pnpm typecheck:consumer && pnpm typecheck:recipes &&
     pnpm -C examples/vike install --frozen-lockfile && pnpm -C examples/vike test &&
     pnpm -C examples/tanstack-start install --frozen-lockfile && pnpm -C examples/tanstack-start test &&
     (cd examples/nextjs && npm ci && npm test) &&
     pnpm exec attw --pack . && pnpm size
   ```

4. Добавьте changeset: `pnpm changeset` (выберите `patch`/`minor`/`major` и напишите строку — она
   попадёт в changelog).
5. Откройте PR. При мерже в `main` CI открывает PR «Version Packages»; его мерж публикует в npm.

## Git-хуки

`pnpm install` ставит хуки [lefthook](https://lefthook.dev) (через скрипт `prepare`) — они гоняют те
же проверки, что и CI, ещё до отправки в remote:

| хук          | что запускает                                                                                         |
| ------------ | ----------------------------------------------------------------------------------------------------- |
| `pre-commit` | Prettier (автофикс и ре-стейдж staged-файлов), ESLint, `tsc --noEmit`                                 |
| `commit-msg` | [commitlint](https://commitlint.js.org) — [Conventional Commits](https://www.conventionalcommits.org) |
| `pre-push`   | `pnpm test:coverage` (полный набор + пороги покрытия)                                                 |

Сообщения коммитов — `type(scope): subject` (`feat` / `fix` / `docs` / `style` / `refactor` /
`perf` / `test` / `build` / `ci` / `chore`). Обойти при необходимости — `git commit --no-verify`.

## Проверка на приложении

Запускайте примеры прямо из исходников (без сборки) через [tsx](https://github.com/privatenumber/tsx):

```bash
npx tsx examples/graphql.ts
```

Либо `pnpm build` и `pnpm pack` — получите tarball, который можно `pnpm add` в другой проект.

## Версии документации {#docs-versions}

В меню `main` выберите опубликованную версию. Откроется главная страница
этой версии на текущем языке. На сайте GitHub Pages корень проекта показывает
ветку `main`, где могут быть ещё не выпущенные изменения. Например,
`v0.27.0/ru/` содержит русскую документацию из тега `v0.27.0`.

Для работы над текущей документацией достаточно `pnpm docs:build`.
Для проверки всего сайта нужны Git, tar и теги из репозитория.

```bash
git fetch origin --tags
pnpm docs:versions
pnpm docs:preview
```

После публикации релиза добавьте тег и полный хеш его коммита в
`scripts/docs-versions.json` отдельным PR. Для аннотированного тега
команда `git rev-parse 'v0.27.0^{commit}'` возвращает хеш коммита.
Сохраните предыдущие записи. Сборка сверяет тег, коммит и версию пакета,
затем в отдельном временном каталоге устанавливает зависимости по lock-файлу
релиза и запускает его генераторы API и текстовой документации.
Проверьте переключение версий и поиск на обоих языках в превью PR.

## Превью PR и тестовая сборка пакета

- **Документация** доступна в артефакте `docs-preview-pr-<N>`. Для PR из
  этого репозитория при настроенном Netlify бот добавляет ссылку на превью.
  Для локальной проверки с тем же корневым путём выполните
  `DOCS_BASE=/ pnpm docs:versions`, затем `DOCS_BASE=/ pnpm docs:preview`.
- **Пакет** из [pkg.pr.new](https://pkg.pr.new) можно установить командой
  `npm i https://pkg.pr.new/Olovyannikov/effector-refetch@<sha>`.
  Бот оставляет точную команду в PR.

## Continuous integration (GitHub Actions)

Воркфлоу в `.github/workflows/`:

| Воркфлоу              | Триггер       | Что делает                                                                                |
| --------------------- | ------------- | ----------------------------------------------------------------------------------------- |
| `ci.yml`              | push / PR     | typecheck · lint · format · coverage · build · кэш · attw · размер · совместимость пакета |
| `release.yml`         | push в `main` | changesets: открывает PR «Version Packages»; при его мерже публикует в npm                |
| `docs.yml`            | push в `main` | собирает доку и деплоит на GitHub Pages (через Actions-артефакт)                          |
| `pr-preview.yml`      | pull_request  | собирает доку PR и грузит её скачиваемым артефактом                                       |
| `pkg-pr-new.yml`      | push / PR     | публикует канарейку через pkg.pr.new                                                      |
| `release-codemod.yml` | ручной запуск | публикует пакет `effector-refetch-codemod` (из `codemod/`) в npm                          |

### Проверка публичного API {#api-checks}

При добавлении пути импорта укажите его в `exports` файла `package.json`,
задайте путь к исходнику в `tsconfig.json` и добавьте точку входа в `vite.config.ts`.
`pnpm build` сверяет экспорты исходников с декларациями ESM и CommonJS,
затем загружает оба JavaScript-файла и проверяет имена доступных значений.
Сигнатуры проверяйте в тестах типов на стороне потребителя.

После сборки запустите `pnpm api:check`. CI сверяет декларации ESM и CommonJS для каждого
пути импорта со снимком `test/public-api.md`. В нём видны порядок перегрузок и изменения
вспомогательных типов, от которых зависят публичные сигнатуры. Комментарии пропускаются.
Изменение снимка требует проверки совместимости. Вспомогательные типы остаются внутренними.

Если вы меняете API намеренно, выполните `pnpm api:update`. Команда пересоберёт пакет
и обновит снимок. Проверьте `git diff -- test/public-api.md`, добавьте тест типов
на стороне потребителя и включите снимок в тот же PR.

`pnpm docs:gen` обновляет [справочник API](/ru/api/reference) на обоих языках.
`pnpm docs:versions` сверяет готовые таблицы с текущими исходниками.
Архивные версии используют генератор из соответствующего тега релиза.

### Проверка рецептов {#recipe-checks}

Запустите `pnpm build && pnpm typecheck:recipes`. Скрипт находит все рецепты
в `docs/recipes` и `docs/ru/recipes`, сверяет имена файлов и подключённые
исходники. Обе версии TypeScript проверяют примеры по декларациям из `dist`.
У трёх приложений ниже свои команды проверки.

Для Apollo, TanStack Query и сгенерированного SDK используется
`moduleResolution: "bundler"`. Проверка дважды запускает генератор в копии
`examples/openapi-pagination` и компилирует примеры с полученным SDK.
Среди этих файлов только для `openapi-ts.config.ts` включён `skipLibCheck`,
поскольку типы плагина hey-api ссылаются на необязательные зависимости.

Каждый блок `ts` или `tsx` проверяется отдельно. Имя временного файла содержит язык, рецепт и номер
строки с началом блока. Типы данных приложения и переменных из предыдущих блоков заданы
в `scripts/recipe-context.d.ts`. Относительные импорты разрешаются рядом с файлами из `examples/`.
Команда `pnpm test` проверяет примеры на локальных ответах.

У [Vike](/ru/recipes/vike), [TanStack Start](/ru/recipes/tanstack-start)
и [Next.js](/ru/recipes/nextjs) отдельные зависимости. Подключайте в эти
рецепты файлы приложения через `<<<`. После сборки библиотеки выполните
команды ниже. Они проверяют код приложений обеими версиями TypeScript,
собирают клиент и сервер, затем проверяют HTML и статусы HTTP.

```bash
pnpm -C examples/vike install --frozen-lockfile
pnpm -C examples/vike test
pnpm -C examples/tanstack-start install --frozen-lockfile
pnpm -C examples/tanstack-start test
(cd examples/nextjs && npm ci && npm test)
```

### Размер ядра {#core-size}

Запустите `pnpm build && pnpm size` из корня репозитория. CI проверяет весь модуль `dist/index.mjs` и три отдельных именованных импорта. Для каждого импорта esbuild удаляет неиспользуемый код и минифицирует результат. Size Limit измеряет размер после сжатия Brotli. Сам Effector в замеры не входит.

| Импорт                |    Лимит |
| --------------------- | -------: |
| `createQuery`         | 11,95 кБ |
| `createMutation`      | 12,17 кБ |
| `createInfiniteQuery` | 15,19 кБ |
| Всё ядро              | 20,60 кБ |

У импортов есть общий код, поэтому складывать их размеры нельзя. Для сравнения двух сборок с точностью до байта запустите `pnpm exec size-limit --json` после каждой сборки. Если вырос только один импорт, проверьте, какой дополнительный код он стал подключать, прежде чем менять лимит в `.size-limit.json`.

### Совместимость npm-пакета {#packed-core}

CI проверяет один npm-архив в 16 изолированных окружениях. В десяти из них ядро устанавливается без фреймворков. Для каждой версии Node.js (18, 20, 22, 24 и 26) проверяются Effector 23.0.0 и версия из lock-файла (`locked`). Два окружения проверяют React DevTools, ещё четыре — подключение React, Vue и Solid. Для успешного статуса `check` должны пройти проверки проекта и все 16 заданий.

В каждом окружении ядра запускаются тесты ESM и CommonJS. Обе версии TypeScript из lock-файла проверяют примеры ядра в форматах `.mts` и `.cts` с разрешением модулей NodeNext. Примеры с React, Vue и Solid проверяет `pnpm typecheck:consumer` в основном проекте.

Чтобы повторить одну проверку, начните в корне репозитория с Node.js ≥ 22.13 и установленными зависимостями. После `cd` можно переключиться на нужную версию Node.js. Для проверки минимальной версии Effector выполните `npm pkg set dependencies.effector=23.0.0` перед `npm install`.

```bash
pnpm build
consumer=$(mktemp -d)
node scripts/prepare-packed.mjs "$consumer"
cd "$consumer"
npm install --ignore-scripts --no-audit --no-fund
npm ls --depth=0
npm test
```

Два задания на Node.js 22 рендерят закрытую и открытую панель DevTools с данными из Effector Scope в режимах разработки и продакшена. Они проверяют ESM и CommonJS с React и React DOM 18.0.0 и с версиями из lock-файла. Чтобы проверить React 18, выполните команды ниже после подготовки архива. Для проверки версий из lock-файла подготовьте новый каталог и пропустите `npm pkg set`.

```bash
cd "$consumer/react"
npm pkg set dependencies.react=18.0.0 dependencies.react-dom=18.0.0
npm install --ignore-scripts --no-audit --no-fund
npm test
NODE_ENV=production npm test
```

На Node.js 22 CI проверяет биндинги со всеми четырьмя сочетаниями версий Effector (23.0.0 и `locked`) и React с React DOM (18.0.0 и `locked`). Версии Vue, Solid и адаптеров Effector берутся из lock-файла. Для Solid используется браузерная сборка.

Тесты передают JSON между ESM и CommonJS и проверяют, что при одновременном монтировании обновляется только клиентский scope. Запрос, созданный другим экземпляром Effector, отклоняется до запуска. В React Suspense снятие барьера в соседнем scope оставляет компонент в ожидании.

Для проверки минимальных версий Effector и React используйте подготовленный выше каталог. Чтобы взять версию из lock-файла, пропустите соответствующую команду `npm pkg set`.

```bash
cd "$consumer/bindings"
npm pkg set dependencies.effector=23.0.0
npm pkg set dependencies.react=18.0.0 dependencies.react-dom=18.0.0
npm install --ignore-scripts --no-audit --no-fund
npm test
```

### Что нужно включить в репозитории один раз

Эти настройки включает мейнтейнер вручную (Actions сам их не настроит):

1. **Pages** — Settings → Pages → Source: **GitHub Actions**. (`docs.yml` деплоит собранный сайт
   через Pages-артефакт.)
2. **Права воркфлоу** — Settings → Actions → General → **Read and write permissions** и
   **Allow GitHub Actions to create and approve pull requests** (для PR «Version Packages»).
3. **Доступ к публикации в npm.** Два способа, по предпочтительности:
   - **Trusted publishing (OIDC) — вообще без токена.** Настройка живёт у **пакета**, а не у
     аккаунта: искать её в Account settings → Packages — типичный неверный поворот
     ([npm/cli#8910](https://github.com/npm/cli/issues/8910)). Идите сразу сюда:

     **<https://www.npmjs.com/package/effector-refetch/access>**

     Там в разделе **Trusted Publishers** нажмите **Add provider** → GitHub Actions и заполните:

     | поле                | значение            |
     | ------------------- | ------------------- |
     | Organization / user | `Olovyannikov`      |
     | Repository          | `effector-refetch`  |
     | Workflow filename   | `release.yml`       |
     | Environment         | _(оставить пустым)_ |

     Workflow filename — это имя файла в `.github/workflows/`, а не отображаемое имя воркфлоу
     («Release»). Со стороны репозитория всё готово: `release.yml` выдаёт `id-token: write`, CI
     поднимает Node 22 и pnpm 11.5.1, а в `package.json` указан соответствующий `repository`.
     После первой публикации этим путём секрет `NPM_TOKEN` можно удалить — нечего ротировать и
     нечему протухать; при желании там же выставьте **Publishing access → Require two-factor
     authentication and disallow tokens**.

     Раздел появляется только после того, как пакет был опубликован хотя бы раз, — поэтому это
     шаг после первого релиза, а не часть начальной настройки.

   - **Секрет `NPM_TOKEN`** — запасной путь, и его по-прежнему использует `release-codemod.yml`.
     Нужен классический **Automation**-токен или Granular с _«bypass 2FA»_; классический
     **Publish**-токен 2FA **не** обходит и падает с
     `E403 … two-factor authentication … is required`.

   pnpm сначала пробует OIDC и откатывается на токен, записывая в лог
   `Skipped OIDC: ERR_PNPM_AUTH_TOKEN_EXCHANGE … (status code 404)`, когда доверенный издатель не
   зарегистрирован, — этот 404 и означает, что первый пункт ещё не сделан.

4. **GitHub App pkg.pr.new** — установите [`pkg-pr-new`](https://github.com/apps/pkg-pr-new) на
   репозиторий, чтобы канарейка публиковалась (до этого шаг — no-op / non-blocking).
