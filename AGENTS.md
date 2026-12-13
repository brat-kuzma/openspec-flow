# OpenSpecFlow 1.17.0

Подключай workflow по разделу «Подключить к проекту» в [README.md](README.md).
В целевом проекте запускай проектный скилл `openspec-flow`.

- Explore определяет границы, модули, режим UI (none, basic, standard, full), Regression, Deploy и QA Run. Выполни
  `node openspec/workflow/flow.mjs discover`, сверь профиль с кодом и CI.
- Propose готовит дизайн и черновик задач. В начале Visual Review уточни
  диаграммы или текстовый вариант. Проверь комплект через
  `node openspec/workflow/flow.mjs check-diagram-skill`. Qwen явно загружает
  Diagram Design на каждый рисунок, Continue собирает оглавление.
  Покажи HTML и дождись согласования архитектуры до реализации.
  Для UI проверь check-ui-skills и отдельно согласуй макет Impeccable по .agents/skills/openspec-flow/ui.md.
- В обязательном QA Plan зафиксируй выбор тестов, включая ручную приёмку.
  На Plan согласуй фазы и зависимости в том же `tasks.md`.
- В Apply запускай выбранные проверки через `flow.mjs`. Запрашивай у
  `openspec-architect` ревью фаз и всей реализации. Для одной фазы достаточно
  общего ревью. Для UI добавь заключение openspec-ui-reviewer. Передай HTML разработчику, запиши его решение через CLI.
- Всегда сверь результат с каждым пунктом QA Plan. Для релиза выполни
  согласованный Regression перед Deploy. Архивируй только после `done` по запросу.
