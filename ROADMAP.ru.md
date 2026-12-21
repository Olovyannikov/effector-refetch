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

Версии служат ориентирами для планирования. Совместимые исправления выпускаем в patch-версиях.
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

## Условия выпуска 1.0

В [задаче о готовности релиза](https://github.com/Olovyannikov/effector-refetch/issues/129) собираем подтверждения по каждому пункту.

- [ ] Закрыты P0 и P1. Нет открытых критических дефектов.
- [ ] Публичный API зафиксирован. После последнего несовместимого изменения в RC прошло не менее 30 дней.
- [ ] Проверено использование в трёх проектах или в равноценных интеграционных сценариях.
- [ ] CI проверяет поддерживаемые версии Node.js, Effector и TypeScript, конкурирующие операции, SSR,
      типы, размер минимального импорта и полной сборки, производительность и установку пакета.
- [ ] Проверены миграции и примеры. Подготовлены версии документации на английском и русском языках.
- [ ] Подтверждена публикация через штатный процесс. Мейнтейнер одобрил выпуск.
