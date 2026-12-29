# Путь к версии 1.0

[English](./ROADMAP.md) · [Ход работ](https://github.com/Olovyannikov/effector-refetch/issues/119) · [Предыдущие этапы](https://github.com/Olovyannikov/effector-refetch/blob/257ebd7/ROADMAP.md)

Цель 1.0 — стабильный API для работы с серверными данными в Effector. Операция сохраняет исходный
`Effect`, а каждый `fork` изолирует состояние по умолчанию. Ядро работает без UI-фреймворков.
Связь с роутером, формами и авторизацией задаёт модель приложения.

Ниже приведён план. Доступность API в установленной версии сверяйте с [историей изменений](./CHANGELOG.md)
и [реестром npm](https://www.npmjs.com/package/effector-refetch).

## Сначала исправляем ошибки

Следим за [восстановлением публикации](https://github.com/Olovyannikov/effector-refetch/issues/130) отдельно от изменений движка. Для каждого исправления P0
нужны воспроизводимый сценарий, регрессионный тест и отдельный PR со ссылкой на задачу.

- Кеш должен разделять [пользователей и запросы](https://github.com/Olovyannikov/effector-refetch/issues/131) и [проверять ответы при предзагрузке](https://github.com/Olovyannikov/effector-refetch/issues/132).
- [Отменённая запись](https://github.com/Olovyannikov/effector-refetch/issues/133) не должна уходить после открытия барьера. [Каждый вызов](https://github.com/Olovyannikov/effector-refetch/issues/134) получает свой
  результат, а [очереди и повторы](https://github.com/Olovyannikov/effector-refetch/issues/135) сохраняют порядок.
- [Успешная запись без тела ответа](https://github.com/Olovyannikov/effector-refetch/issues/136) не должна повторяться из-за ошибки разбора JSON.
- [Оптимистическая правка](https://github.com/Olovyannikov/effector-refetch/issues/137) относится к конкретной записи. [Сброс списка](https://github.com/Olovyannikov/effector-refetch/issues/138) исключает возврат
  устаревших страниц и ошибок.
- Проверяем [типы пакета](https://github.com/Olovyannikov/effector-refetch/issues/139), [завершение SSR и восстановление состояния](https://github.com/Olovyannikov/effector-refetch/issues/140) и [разные параметры Suspense](https://github.com/Olovyannikov/effector-refetch/issues/141).

## Порядок изменений

В таблице приведены версии из первоначального плана. [PR #147](https://github.com/Olovyannikov/effector-refetch/pull/147) собирает изменения для 0.28.0 отдельно от подготовки 1.0.
Совместимые исправления выпускаем в patch-версиях.
Для несовместимых изменений до 1.0 готовим minor-релиз, описание миграции и примеры на двух языках.

| Этап      | Результат                                                                                                                                                                                                                                                                                                                       |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0.27.x    | Исправления P0, совместимые с текущим API                                                                                                                                                                                                                                                                                       |
| 0.28–0.29 | [Жизненный цикл](https://github.com/Olovyannikov/effector-refetch/issues/120) и [конкурентность](https://github.com/Olovyannikov/effector-refetch/issues/121). Один конечный исход на запуск, включая отмену                                                                                                                    |
| 0.30      | [Кеш](https://github.com/Olovyannikov/effector-refetch/issues/22) на сторах с адаптерами для хранения данных и явной сериализацией                                                                                                                                                                                              |
| 0.31      | [Ошибки, HTTP и контракты](https://github.com/Olovyannikov/effector-refetch/issues/122). Проверяем преобразованное значение и типы ошибок                                                                                                                                                                                       |
| 0.32–0.33 | [Мутации](https://github.com/Olovyannikov/effector-refetch/issues/123) и [пагинация](https://github.com/Olovyannikov/effector-refetch/issues/124) используют общие правила выполнения                                                                                                                                           |
| 0.34–0.35 | [SSR](https://github.com/Olovyannikov/effector-refetch/issues/126), [публичные типы](https://github.com/Olovyannikov/effector-refetch/issues/127), [миграция](https://github.com/Olovyannikov/effector-refetch/issues/128) и [проверка преобразованных приложений](https://github.com/Olovyannikov/effector-refetch/issues/142) |

Расширенные [подписки и хуки](https://github.com/Olovyannikov/effector-refetch/issues/125), выборочная отмена, динамические теги и дополнительные
режимы пагинации относятся к P2. Они могут выйти отдельно. Потоковый SSR и RSC отложены до стабилизации.

## Кандидат на выпуск 1.0

Первый кандидат — [коммит `d787a27`](https://github.com/Olovyannikov/effector-refetch/tree/d787a2709c7e7d16678800c93c9c6ed84de282e4).
Проверить сборку можно в тестовом проекте с установленным Effector 23.

```bash
npm install https://pkg.pr.new/effector-refetch@d787a2709c7e7d16678800c93c9c6ed84de282e4
```

В `package.json` сборки пока указана версия `0.27.0`. Отличить её от релиза в npm можно по URL
в lock-файле. При [обновлении с 0.27.x](https://olovyannikov.github.io/effector-refetch/ru/guide/migration#engine-access)
проверьте повторные запросы, подписки на события fallback, сохранённые данные и созданные вручную
объекты `QueryState`. Если найдёте регрессию, укажите коммит, путь импорта и минимальный пример
в [задаче о готовности релиза](https://github.com/Olovyannikov/effector-refetch/issues/129).

Фиксируем документированные экспорты, публичные поля и методы, а также их поведение во
[всех десяти точках входа](https://github.com/Olovyannikov/effector-refetch/blob/d787a2709c7e7d16678800c93c9c6ed84de282e4/test/public-api.md).
Снимок сигнатур включает вспомогательные типы, чтобы были видны изменения публичных типов.
Поля `__` остаются внутренними. Устаревшие псевдонимы доступны на время миграции.

Мейнтейнер утверждает эту версию API при слиянии PR, который закрывает [#305](https://github.com/Olovyannikov/effector-refetch/issues/305).
С момента слияния по UTC отсчитываем 30 полных суток. При несовместимом изменении типов или поведения
записываем в #129 новый коммит, причину и время слияния по UTC и начинаем отсчёт заново.
Совместимые исправления сохраняют срок. Выпуск 1.0 требует отдельного решения.

## Условия выпуска 1.0

Проверки кандидата отражены в [CI](https://github.com/Olovyannikov/effector-refetch/actions/runs/52486487421)
и [сборке документации](https://github.com/Olovyannikov/effector-refetch/actions/runs/52486487535).
Итоги финальной проверки собираем в [#129](https://github.com/Olovyannikov/effector-refetch/issues/129).

- [x] Закрыты задачи реализации P0 и P1. Открытых критических дефектов при проверке не обнаружено.
- [x] Проверены изоляция запросов, навигация и обработка ошибок в Vike, Next.js и TanStack Start.
- [x] Проверены поддерживаемые версии Node.js, Effector и TypeScript, конкурирующие операции, SSR,
      типы, размеры сборок, производительность и установка пакета из архива.
- [x] Проверены миграции и примеры. Собрана документация main и v0.27.0 на английском и русском языках.
- [x] Проверены [публикация и создание тега](https://github.com/Olovyannikov/effector-refetch/actions/runs/50767480485).
- [ ] Прошло 30 суток после утверждения API или последнего несовместимого изменения.
- [ ] Финальный кандидат повторно проверен на критические дефекты, совместимость и готовность документации и релиза.
- [ ] Мейнтейнер явно одобрил выпуск 1.0.
