# OpenSpecFlow 1.17.0

Подключай workflow по разделу «Подключить к проекту» в [README.md](README.md).
В целевом проекте запускай проектный скилл `openspec-flow`.

- На Explore запроси решение разработчика о маршруте, диаграммах и проверках.
- В Propose подготовь `design.md` для штатного Continue. Покажи HTML Visual
  Review и дождись решения по архитектуре до реализации.
- Перед Visual Review проверь комплектный Diagram Design командой
  `node openspec/workflow/flow.mjs check-diagram-skill`. Для каждого выбранного
  рисунка Qwen явно загружает этот скилл, а Continue собирает оглавление.
- В Apply запусти сабагента `openspec-architect` и передай его HTML-отчёт
  разработчику. Сохрани решение через `flow.mjs`: продолжить, принять
  обоснованное отклонение, вернуться к коду или к дизайну.
