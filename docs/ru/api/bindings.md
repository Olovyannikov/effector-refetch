# Биндинги фреймворков

Query реализует протокол effector `@@unitShape`, поэтому его можно передать прямо в
`useUnit` из **effector-react**, **effector-vue** или **effector-solid** — без обёрток.

```tsx
// React
import { useUnit } from 'effector-react';

function UserCard({ id }: { id: number }) {
  const { data, pending, error, refetch } = useUnit(userQuery);
  return pending ? <Spinner /> : <div onClick={() => refetch(id)}>{data?.name}</div>;
}
```

```vue
<!-- Vue -->
<script setup lang="ts">
import { useUnit } from 'effector-vue/composition';
const { data, pending, refetch } = useUnit(userQuery);
</script>
```

`useUnit(query)` отдаёт `{ data, error, status, pending, inFlight, fetching, isInitialLoading, isRefetching,
stale, recovered, enabled, params, dataParams, errorParams, start, refetch, refresh, setData, updateData, reset, cancel }`. `isInitialLoading` — прогон
без реальных данных (скелетон); `isRefetching` — прогон поверх имеющихся данных (спиннер).
Поле `recovered` показывает, что данные на экране получены через `fallback`.

В `useUnit(query)` и `useQuery(query)` поле `dataParams` относится к отображаемым данным,
а `errorParams` — к текущей ошибке. Для повторного запуска используйте `params`.

В `useUnit` и `useQuery` поле `inFlight` показывает число незавершённых вызовов,
а `fetching` — выполняется ли сейчас эффект. В React это значения, в Vue — refs,
в Solid — функции доступа. Например, за закрытым барьером `pending` может быть
`true`, а `fetching` — `false`.

Оба хука привязывают [`setData` и `updateData`](/ru/api/queries#scoped-writes)
к скоупу компонента. Например, `updateData((prev) => prev.trim())` изменяет
строку в этом скоупе, если у запроса задано `initialData: ''`.

## Хелперы useQuery

Тонкие хелперы с производными флагами (`isInitial / isPending / isDone / isFail`):

```tsx
// React — effector-refetch/react
import { useQuery } from 'effector-refetch/react';
const { data, isPending, isFail, error, start } = useQuery(userQuery);
useEffect(() => start(id), [id]); // запросы не стартуют сами
```

```vue
<!-- Vue — effector-refetch/vue (возвращает ref-ы) -->
<script setup lang="ts">
import { useQuery } from 'effector-refetch/vue';
const { data, isPending, isDone, start } = useQuery(userQuery);
</script>
```

```tsx
// Solid — effector-refetch/solid (возвращает accessor-ы — вызывайте их)
import { useQuery } from 'effector-refetch/solid';

function UserCard(props: { id: number }) {
  const { data, isPending, isFail, start } = useQuery(userQuery);
  start(props.id); // запросы не стартуют сами
  return <div>{isPending() ? 'Loading…' : data()?.name}</div>;
}
```

React работает с `<Provider value={scope}>`, Vue — с `EffectorScopePlugin`, Solid — с
`<Provider>` из effector-solid; всё для SSR / `fork`. Биндинги требуют соответствующих
опциональных peer-зависимостей (`react`+`effector-react` / `vue`+`effector-vue` /
`solid-js`+`effector-solid`).

### Один экземпляр Effector на приложение

Создавайте запрос и подключайте провайдер и хук из одного набора пакетов.
Внутри приложения используйте либо `import`, либо `require`. Даже одна установленная
версия Effector может загрузиться дважды, если сборщик подключит обе точки входа.

Если `useQuery` или React-хук `useSuspenseQuery` выдаёт ошибку `Use one Effector runtime`,
проверьте импорты в модели и компоненте. Убедитесь, что они используют одну версию
`effector-refetch`. В старых версиях запросы не сохраняли ссылку для этой проверки.
Хук из другого экземпляра Effector может
прочитать данные из нужного scope, а результат обновления записать в глобальное
состояние. Хуки библиотеки останавливают такой вызов до запуска. При прямом вызове
`useUnit` этой проверки нет.

Функции [автоматического обновления](/ru/recipes/auto-refetch) выполняют ту же
проверку до регистрации обработчиков и вызова `setup` у триггера. Она сравнивает
экземпляры Effector у функции и запроса. Для скоупа, сторов и событий триггера
тоже используйте тот же экземпляр. Проверка не определяет их происхождение.

Если хук видит начальное состояние вместо данных провайдера, проверьте, нет ли в сборке
двух копий фреймворка или адаптера. Разные экземпляры `effector-react` или `effector-solid`
могут создать отдельные контексты. Хук не отличит невидимый провайдер от обычной работы
без него.

Сервер и клиент могут использовать разные форматы модулей. Создайте запрос с одинаковым
именем в каждой сборке, передайте [сериализованное состояние](/ru/recipes/ssr-and-testing)
в JSON и восстановите его в клиентском scope. Сами запросы и scope оставьте в том приложении,
где они созданы.

## Рефетч на маунте

`useQuery` (во всех трёх фреймворках) принимает объект опций — `refetchOnMount` перезапрашивает
запрос **с его последними параметрами**, когда компонент подписывается:

```ts
useQuery(userQuery, { refetchOnMount: true }); // рефетч только если данные устарели
useQuery(userQuery, { refetchOnMount: 'always' }); // обновить даже свежие данные
```

Отключённый запрос и запрос, который ещё ни разу не запускали, остаются в покое.
При `true` во время монтирования проверяются флаг `$stale` и срок свежести данных
в текущем scope. Достаточно одного условия для повторного запроса — флаг выставлен
или срок истёк. Это касается и данных, восстановленных после SSR.

Например, при `staleAfter: 30_000` компонент, смонтированный через 30 секунд после записи
в кэш, обновит данные, даже если `$stale` всё ещё равен `false`. Таймер при этом не запускается.
Режим `'always'` пропускает проверку свежести.

Если в текущем scope уже идёт загрузка по этому запросу, оба режима используют её,
даже когда запрос запустили вручную. Когда два компонента монтируются одновременно,
первый может запустить обновление, а второй подпишется на результат. Размонтирование
любого из них не отменяет загрузку. После успеха или ошибки следующий компонент
при монтировании снова проверит условия. В других scope запросы работают независимо.
Для явных вызовов `start` и `refetch` по-прежнему действуют настройки кэша и конкурентности.

## Suspense (React)

`useSuspenseQuery(userQuery, id)` возвращает данные для указанного `id`. При первой
загрузке React показывает `fallback` ближайшего `<Suspense>`. При ошибке
управление получает ближайший Error Boundary.

Если компонент уже показал результат, при обновлении того же ключа в том же scope
данные остаются на экране. Успешный ответ заменит их, отмена сохранит прежнее
значение, а окончательная ошибка попадёт в Error Boundary. Для индикатора обновления
всего запроса используйте `useUnit(userQuery.$isRefetching)`. При переходе на новый
ключ без данных, сбросе запроса или блокировке барьером снова возможен `fallback`.

В одном scope два компонента с `id={1}` делят один запуск. Компонент с `id={2}`
может загрузить данные параллельно, даже при `TAKE_LATEST`. Если поменять ID во
время загрузки, поздний ответ для прежнего ID не попадёт в новый компонент.
В ключ входят и аргумент хука, и результат `mapParams`. Используйте совместимые
с JSON значения. Порядок полей объекта не важен.

Если данные пользователя 1 загрузили заранее, а пользователь 2 ещё загружается
при монтировании обоих компонентов, первый сразу покажет данные. Ждать будет
только второй. При этом общий статус запроса может оставаться `pending`.
Suspense проверяет ключ последнего завершённого запроса, в том числе после
гидратации. Ошибка с тем же ключом попадёт в Error Boundary этого компонента.
Если запрос с таким ключом уже выполняется, компонент присоединится к нему.

Если `source` меняется, пока компонент ждёт первый результат, React снова проверяет
ключ. Например, при смене языка с `en` на `ru` загрузка `ru/7` может начаться до
завершения запроса `en/7`. Если `mapParams` вернул тот же ключ, компоненты продолжают
ждать общий запрос. При ручном запуске вызывающий код получит свой результат.

```tsx
import { Suspense } from 'react';
import { useSuspenseQuery } from 'effector-refetch/react';

function UserName({ id }: { id: number }) {
  const user = useSuspenseQuery(userQuery, id); // подвешивается до готовности
  return <span>{user.name}</span>;
}

function Page({ id }: { id: number }) {
  return (
    <ErrorBoundary fallback={<p>Не удалось загрузить</p>}>
      <Suspense fallback={<Spinner />}>
        <UserName id={id} />
      </Suspense>
    </ErrorBoundary>
  );
}
```

Хук запускает запрос в микрозадаче после рендера или присоединяется к уже
запущенному запросу с тем же ключом. После `query.cancel()` React может повторить
чтение, даже если транспорт не завершился. `query.reset()` сбрасывает все ключи
запроса в текущем scope. У `query.$data` и `useQuery` по-прежнему одно общее значение.

Хук предназначен для **клиентского Suspense**. После гидратации он использует
данные только при совпадении параметров. Если задано `paramsSerialize: 'ignore'`
или `mapParams` зависит от `source`, хук загружает данные заново. В снимке нет
всех параметров для проверки ключа. Потоковый SSR не поддерживается.
