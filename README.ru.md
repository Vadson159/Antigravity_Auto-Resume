# Auto-Resume for Antigravity

Плагин для **Google Antigravity** без внешних зависимостей, который отслеживает **5-часовой** и **недельный** таймеры сброса квоты, предоставляет интерактивный **MCP App UI прямо в чате (без CDP и флага `--remote-debugging-port`)** плюс опциональный Shadow-DOM чекбокс **`Auto resume task after quota refresh`** внутри карточки ошибки лимита, автоматически обнаруживает фоновые чаты с лимитом квоты и возобновляет работу агента после её обновления.

*Read in [English](README.md)*

<p align="center">
  <img src="docs/preview-chat-widget.png" alt="Auto-Resume for Antigravity — Инлайн-виджет в сообщении о лимите квоты в чате" width="760" />
  <br />
  <sub><em>Инлайн-виджет <code>Auto resume task after quota refresh</code> прямо в карточке лимита квоты в чате: обратный отсчёт, чипы 5ч и недельной квоты, циклы <code>∞</code>, промпт с <code>{handoff}</code>, расписание и Snooze</em></sub>
</p>

<p align="center">
  <img src="docs/preview-sidebar-monitor.png" alt="Auto-Resume for Antigravity — Боковая панель мониторинга квот и очереди" width="560" />
  <br />
  <sub><em>Боковая панель <strong>Auto-Resume</strong>: 5ч и недельные таймеры со sparkline-графиками и Burn Rate ETA, приоритетная очередь (<code>1 by 1</code>), Wake Lock и история запусков</em></sub>
</p>

<p align="center">
  <img src="docs/preview-widget-studio.png" alt="Auto-Resume for Antigravity — Конструктор виджета чата (Widget Studio)" width="620" />
  <br />
  <sub><em>Студия настройки инлайн-виджета (<strong>Custom Chat Window</strong>) с живым превью, пресетами (Default, OLED, Minimal, Glass), цветами и экспортом JSON</em></sub>
</p>

---

## Возможности

- **Интерактивный MCP App UI прямо в чате (без CDP и флагов запуска)**:
  - Самодостаточное SEP-1865 MCP-приложение (`ui://quota-auto-resume/dashboard.html`, `text/html;profile=mcp-app`) без внешних ресурсов и без `--remote-debugging-port`.
  - Встраивается инлайн в чат при вызове `get_quota_status`, `list_queue` и `list_conversations`, а также открывается в боковой панели (`aux_pane`) или глобальном сайдбаре (`global`) через `open_dashboard`.
  - Показывает живые таймеры 5ч и недельной квоты, 24ч SVG-sparkline, Burn Rate ETA, быстрые кнопки для активного чата, управление очередью (`В очередь` / `Снять` / `+15м` / `+1ч` / `Пауза` / `Запустить сейчас` / `Пауза всех`) и поиск/массовую постановку фоновых чатов с лимитом.
- **Авто-обнаружение и массовая постановка в очередь (`ConversationService/ListConversations`)**:
  - Сканирует недавние фоновые диалоги по всем проектам через `ConversationService/ListConversations` (всегда запрашивая топ-50, чтобы чаты с лимитом поднимались наверх списка), обогащая их данными из локальной SQLite БД и `Stop`-хука, с автоматическим локальным фоллбэком при недоступном Language Server.
  - Доступно в секции **Недавние диалоги** в сайдбаре (фильтр `Все` / `С лимитом`, чекбоксы выбора, кнопки **Поставить все с лимитом** и **В очередь выбранные**), в MCP App UI, через MCP-тулы (`list_conversations`, `arm_all_limited`) и CLI (`conversations`, `arm-all-limited`).
- **Чекбокс прямо в сообщении о лимите квоты в чате (опциональный CDP)**:
  Встраивает аккуратный Shadow-DOM виджет **`Auto resume task after quota refresh`** непосредственно в карточку ошибки лимита квоты (с резервным размещением над полем ввода, если вёрстка баннера изменилась). Не конфликтует с `agy-capsule` и подстраивается под светлую и тёмную темы Antigravity.
- **Отслеживание 5-часового и недельного лимитов (5h & Weekly)**:
  Читает актуальные бакеты квот (`5h` и `weekly`) по группам моделей (`Gemini`, `Claude`, `Argon`, `Carbon` и др.) через локальный Antigravity Language Server (`RetrieveUserQuotaSummary`) с резервным чтением из renderer-контекста и парсингом времени сброса из текста самой ошибки.
  - **Приоритет недельного лимита**: если исчерпана недельная квота (`0%`), плагин корректно ждёт именно недельный сброс, даже если 5-часовое окно сбросилось раньше.
  - **Верификация обновления**: перед отправкой сообщения плагин выжидает настраиваемый буфер (по умолчанию `15 сек`) и перепроверяет, что квота на сервере действительно стала `> 0%`.
- **Безопасное автоматическое возобновление**:
  - Использует официальный интерфейс сайдкаров Antigravity `agentapi send-message <conversationId> <prompt>` — работает даже для фоновых вкладок и кросс-проектных диалогов.
  - **Защита от сна и перезапуска**: очередь хранится на диске (`~/.gemini/config/quota-auto-resume/state.json`), а планировщик сверяется с реальными часами каждые 5 секунд — пробуждение ноутбука после 5-часового сна мгновенно запускает проверку и возобновление.
  - **Защита от дублей**: если вы вручную переключились на другую модель, купили кредиты или сами продолжили чат до сброса квоты, плагин обнаружит новые шаги в локальной БД / статус `RUN_STATE_RUNNING` и автоматически снимет задачу с ожидания.
- **Умная очередь, расписание, Snooze и контроль циклов**:
  - **Приоритеты (↑/↓) и последовательный запуск («по одному»)**: можно задать порядок задач в очереди и включить режим `1 by 1` с ожиданием `RUN_STATE_IDLE` предыдущего чата и/или настраиваемой паузой `N` секунд.
  - **Отложенный запуск по времени / Snooze + массовые действия**: запуск в заданное локальное время (`HH:MM`) или через `+N` мин, кнопки Snooze (`+15м` / `+1ч`), выбор времени и сброс таймера прямо в **инлайн-виджете чата** (вкладка `Resume`) и в сайдбаре, а также «Пауза всех» / «Очистить очередь» в шапке очереди.
  - **Режим «До завершения» (`1×` / `∞` с авто-завершением)**: повторяет циклы до заданного лимита и автоматически закрывает цикл как `completed` с Toast/Webhook-уведомлением «Задача готова», когда агент чисто завершает работу (`NO_TOOL_CALL` + `fullyIdle`).
  - **Graceful Checkpoint (`PreInvocation`-хук) → `{handoff}`**: когда квота активной группы падает ниже порога (по умолчанию `≤ 5%` или Burn Rate ETA `≤ 3 мин`), тихо подсказывает агенту завершить текущую атомарную правку и вызвать MCP-тул `save_checkpoint({ conversationId, done, nextStep, files })`, после чего переменная `{handoff}` автоматически подставляется в промпт возобновления.
  - **Надёжность при сне и краше**: автоматическое восстановление задач, прерванных в статусе `resuming`, и wake-from-sleep grace period при скачке системного времени (`> 60с`), чтобы сеть и Language Server успели восстановиться.
  - **Раздельные правила для 5h и Weekly**: опция «авто-ставить только при 5-часовом лимите, но не при недельном».
  - **Окно тишины (Quiet Hours)** и **Git / Branch Guard**: не запускать возобновление в запрещённые часы, а также автоматически ставить задачу на паузу с предупреждением, если за время ожидания сменилась git-ветка или появились новые коммиты.
- **Персистентная история расхода (Sparkline), Burn Rate и событийный Wake Lock**:
  - Сохраняет лёгкий ring-buffer замеров до 72 часов (`quota_history.json`) для мгновенного Burn Rate после рестарта, компактного SVG-графика (sparkline) в карточке группы и аналитики расхода за 24ч.
  - Опциональная защита от сна ОС с режимом **«Только от сети (AC)»**: на Windows работает единый долгоживущий событийный `-MTA` PowerShell-воркер (`SetThreadExecutionState` + `SystemEvents.PowerModeChanged` + `GetSystemPowerStatus`) с экспоненциальным backoff при сбоях и без периодических спавнов `powershell.exe`; на macOS — `caffeinate` + `pmset`; на Linux — `systemd-inhibit` + `/sys/class/power_supply`.
- **Уведомления, внешние вебхуки и усиление безопасности**:
  - Нативные Windows Toast уведомления (WinRT `ToastNotificationManager`), macOS `osascript`, Linux `notify-send`.
  - Webhook-уведомления (**Telegram / Discord / Slack / ntfy / Generic JSON**) с **автоматическим ретраем** (exponential backoff + `Retry-After`), **фильтрацией событий** по типам (`resumed`, `completed`, `failed`, `low_quota`, `git_guard_paused`, `armed`) и кнопкой **Тест уведомления** в настройках.
  - **Маскировка секретов**: токены, креды и query-параметры в `webhookUrl` автоматически маскируются во всех MCP-тулах, ресурсах и выводе CLI, сохраняя реальный URL на диске (передача замаскированного URL обратно не затирает сохранённый секрет).
  - **Пофайловое хранение хуков без гонок (`hook_store.mjs`)**: `Stop` и `PreInvocation` хуки пишут атомарные JSON-файлы на каждый диалог (`hook_events/`, `conversation_context/`, `checkpoint_state/`) с защитой от path traversal и зарезервированных имён Windows (с обратной совместимостью чтения старых монолитных JSON), исключая потерю событий при параллельных чатах.
- **Боковая панель (`Auto-Resume` AUX_PANE), кнопка в левом сайдбаре и студия виджета**:
  - Чистая 4-вкладочная структура (**Монитор** · **Диалоги** · **Виджет** · **Настройки** с категориями и скрытием неактивных подопций), переключаемые графики за 24ч, встроенный редактор задач (с **живым предпросмотром раскрытого промпта**), массовый выбор в **Недавних диалогах**, свои пресеты промптов, `{lastTask}` / `{handoff}` и студия виджета с живым превью и JSON экспортом/импортом.
  - **Кнопка быстрого открытия в левом сайдбаре (CDP)**: добавляет нативный пункт **Auto-Resume** под **Customizations** со счётчиком очереди — фокусирует открытую вкладку сайдкара или мгновенно открывает выдвижную правую панель без перехода в настройки плагинов.
  - Оптимизированный опрос: сайдбар тикает таймеры локально раз в `1с`, синхронизирует обзор раз в `4с` и недавние диалоги раз в `12с`; `settings.json`, SQLite БД и пофайловые хуки кэшируются по `mtimeMs`/`size`.
  - Виджет в чате и лаунчер работают на `MutationObserver` с debounce (без лишних полных сканов DOM/Fiber каждый тик).
- **Встроенный zero-dep MCP-сервер (`mcp_config.json`), хуки `Stop` + `PreInvocation`, skill (`/auto-resume`) и CLI**:
  - **14 MCP-тулов** (13 для модели + 1 app-only `bulk_queue_action`) с MCP Tool Annotations: `get_quota_status`, `list_queue`, `open_dashboard`, `list_conversations`, `arm_all_limited`, `arm_conversation`, `disarm_conversation`, `update_task`, `bulk_queue_action`, `resume_now`, `get_history`, `get_settings`, `update_settings`, `save_checkpoint`.
  - **4 MCP Resources**: `auto-resume://status`, `auto-resume://queue`, `auto-resume://history` и `ui://quota-auto-resume/dashboard.html` (`text/html;profile=mcp-app`) поверх аутентифицированного loopback API (`control.json`).

---

## Установка

Требования: **Node.js >= 22.5** (для встроенных `node:sqlite`, `WebSocket`, `fetch`; внешние npm-зависимости не требуются).

### Windows

Запустите скрипт из папки репозитория:

```bat
install.bat
```

### macOS / Linux

```sh
sh install.sh
```

Плагин копируется в `~/.gemini/config/plugins/quota-auto-resume`. Ваши настройки и очередь хранятся отдельно в `~/.gemini/config/quota-auto-resume/` и сохраняются при обновлениях.

### Активация в Antigravity

1. Откройте **Customizations → Installed** в Antigravity и убедитесь, что плагин **Auto-Resume** включён.
2. Включите сайдкар / расширение **Auto-Resume** в боковой панели (**Extensions**).
   - **Интерактивный UI без CDP работает сразу**: используйте боковую панель **Auto-Resume**, `Stop`-хук или встроенный **MCP App UI** прямо в чате / `aux_pane` / глобальном сайдбаре (`get_quota_status`, `list_queue`, `list_conversations`, `open_dashboard`).
3. **(Опционально) Для встраивания Shadow-DOM чекбокса прямо внутрь нативных карточек ошибки лимита** (как в `agy-capsule`) запустите Antigravity с локальным отладочным портом:
   ```text
   --remote-debugging-port=0 --remote-debugging-address=127.0.0.1
   ```
   > Если вы уже используете `agy-capsule` с нижней капсулой, этот флаг у вас уже включён — ничего дополнительно настраивать не нужно!

---

## Архитектура

```text
quota-auto-resume/
├── plugin.json                     # Манифест плагина Antigravity
├── hooks.json                      # Stop и PreInvocation хуки
├── mcp_config.json                 # Конфигурация встроенного zero-dep MCP-сервера
├── scripts/
│   ├── quota-hook.mjs              # Обработчик Stop-хука (пофайловый hook_store + авто-завершение ∞)
│   ├── pre-invocation-hook.mjs     # Обработчик PreInvocation-хука (Graceful Checkpoint → save_checkpoint)
│   ├── mcp-server.mjs              # Zero-dep stdio MCP-сервер (14 tools + 4 resources вкл. MCP App UI)
│   ├── auto-resume-cli.mjs         # CLI для управления живым сайдкаром (/auto-resume)
│   └── check.mjs                   # Zero-dep проверка синтаксиса, манифестов, версий и бандлов
├── jsconfig.json                   # Конфигурация zero-build проверки JSDoc-типов (`tsc --noEmit`)
├── skills/auto-resume/SKILL.md     # Команда /auto-resume
├── assets/logo.svg                 # Иконка плагина
├── .github/workflows/ci.yml        # GitHub Actions CI (Linux/Windows/macOS: check + typecheck + test)
└── sidecars/quota_auto_resume/
    ├── sidecar.json                # Описание сайдкара и AUX_PANE панели
    ├── server.mjs                  # Точка входа: планировщик, discovery, API панели, control-сервер, CDP
    ├── version.mjs                 # Единый источник версии из plugin.json
    ├── fs_utils.mjs                # Атомарная запись JSON с ретраями renameSync на Windows
    ├── loopback_fetch.mjs          # Loopback-only HTTP-клиент для локального LS и control-сервера
    ├── hook_store.mjs              # Пофайловое хранилище хуков, контекста и чекпоинтов без гонок
    ├── quota_errors.mjs            # Классификатор ошибок квоты и парсер времени сброса
    ├── quota_tracker.mjs           # Трекер 5h & weekly квот, Burn Rate и 72ч история/sparkline
    ├── conversation_reader.mjs     # Read-only чтение SQLite/protobuf диалогов (+ {lastTask})
    ├── conversation_discovery.mjs  # Авто-обнаружение ListConversations (топ-50) и массовый arm
    ├── mcp_app_ui.mjs              # Самодостаточный SEP-1865 MCP App HTML-виджет (без CDP)
    ├── prompt_expander.mjs         # Раскрытие шаблонов промптов (+ {handoff}) для Node и UI
    ├── queue_policy.mjs            # Quiet Hours, расписание, приоритеты, sequential gate
    ├── state_store.mjs             # Персистентное хранилище задач (с recovery) и handoff-чекпоинтов
    ├── resume_scheduler.mjs        # Координатор планировщика, цикл tick, wake-from-sleep grace period
    ├── scheduler_tasks.mjs         # CRUD задач, arm/disarm, snooze, pause/unpause, чекпоинты
    ├── scheduler_signals.mjs       # Приём сигналов квоты из хуков/DOM/БД и обработка normal_stop
    ├── scheduler_execution.mjs     # Пре-лаунч гейты (Quiet Hours, Git Guard, sequential) и запуск resume
    ├── scheduler_views.mjs         # Сборка view-моделей диалога, обзора и истории
    ├── git_guard.mjs               # Git / Branch Guard для workspacePaths
    ├── wake_lock.mjs               # Событийный -MTA воркер Windows и battery-aware wake lock macOS/Linux
    ├── widget_shared.mjs           # Общая логика виджета, таймеров и пресетов промптов
    ├── chat_injector.mjs           # Фасад CDP-инжектора
    ├── cdp/
    │   ├── client.mjs              # CDP discovery, WebSocket-клиент и цикл синхронизации
    │   ├── dom_scanner.mjs         # DOM / React Fiber сканер и классификатор баннеров квоты
    │   ├── widget_assets.mjs       # Shadow DOM CSS, EN/RU локализация и шаблон карточки
    │   ├── widget_renderer.mjs     # Рендерер Shadow DOM карточки, биндинги и Snooze/Schedule контролы
    │   ├── widget_observer.mjs     # Контроллер сканирования DOM на MutationObserver с debounce
    │   ├── launcher.mjs            # Кнопка Auto-Resume в левом сайдбаре и выдвижная панель
    │   └── widget_runtime.mjs      # Скомпонованный рантайм CDP-виджета и лаунчера
    ├── sidebar_ui.mjs              # Сборщик HTML панели без сборщиков и зависимостей
    ├── ui/
    │   ├── sidebar.html            # Шаблон боковой панели
    │   ├── sidebar.css             # Стили панели, sparkline, превью промпта и конструктора
    │   ├── sidebar_core.js         # Общее состояние, i18n, API, sparkline и 1с тикер
    │   ├── widget_studio.js        # Live preview и студия кастомизации инлайн-виджета
    │   ├── sidebar.js              # Монитор, недавние диалоги с массовым arm, редактор задач и настройки
    │   └── i18n.mjs                # Словари локализации EN / RU
    ├── host_bridge.mjs             # Асинхронный клиент agentapi и ConversationService (List/Get)
    ├── settings.mjs                # Персистентные настройки, маскировка webhookUrl и mtime-кэш
    ├── notifier.mjs                # Нативные Windows Toast и Webhook-уведомления с ретраями и фильтрацией
    └── watchdog.mjs                # Watchdog Language Server и рекурсивный self-reload
```

---

## Тестирование и валидация

```bash
npm run check
npm run typecheck
npm test
agy plugin validate --strict .
```

## Лицензия

[MIT](LICENSE)

---

<p align="center">
  Если проект <strong>Auto-Resume for Antigravity</strong> оказался полезен, вы можете поддержать разработку:<br /><br />
  <a href="https://ko-fi.com/vadson"><img src="https://storage.ko-fi.com/cdn/brandasset/v2/support_me_on_kofi_blue.png" alt="Support me on Ko-fi" height="54" /></a>
  &nbsp;&nbsp;
  <a href="https://buymeacoffee.com/vadson"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" height="54" /></a>
</p>
