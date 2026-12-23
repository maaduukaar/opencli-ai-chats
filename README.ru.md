# OpenCLI AI Chats

[English](README.md) · [Русский](README.ru.md) · [简体中文](README.zh-CN.md)

[Шесть навыков на skills.sh](https://skills.sh/maaduukaar/opencli-ai-chats) · [`compare-ai-chats` вошёл в Agentic Awesome Skills v23.1.0](https://github.com/sickn33/agentic-awesome-skills/tree/v23.1.0/skills/compare-ai-chats)

Отправляйте запросы и файлы в **Алису AI, DeepSeek, GigaChat, Kimi и Qwen** из терминала. Сохраняйте ответы в Markdown, возвращайтесь к прерванным диалогам и сравнивайте несколько чатов на одних и тех же заданиях.

Пять адаптеров работают через [OpenCLI](https://github.com/jackwener/OpenCLI) и ваш профиль Chrome. Ключи API нейросетей не нужны. Это независимый проект. Правила сервисов, ограничения аккаунтов и тарифов сохраняются.

## Попробовать без браузера

Из корня репозитория запустите предпросмотр, а затем проверку **вымышленных** ответов. Достаточно Python 3.11+ без сторонних пакетов.

```sh
python benchmark/run.py examples/benchmark.json
python benchmark/run.py examples/benchmark.json --replay examples/replay
```

Первая команда покажет задания и вложения. Вторая проверит четыре ответа и сохранит сводку Markdown, результаты JSON и журнал событий в новой подпапке `runs/`. Веб-чаты не открываются. Время генерации для сохранённых ответов не рассчитывается. [Описание бенчмарка](benchmark/README.md).

## Установка

Нужны Node.js 22+, Git, Chrome и [расширение Browser Bridge](https://github.com/jackwener/OpenCLI#readme). В OpenCLI 2.2 удалили старый установщик плагинов. Теперь подключаем [локальные JS-адаптеры](https://github.com/jackwener/OpenCLI/blob/main/docs/guide/extending-opencli.md). Один способ проверен на версиях 2.2.0 и 2.1.0. Команды подходят для PowerShell, Bash и zsh. Если репозиторий уже скачан, откройте его папку вместо повторного клонирования.

```sh
npm install -g @jackwener/opencli
git clone https://github.com/maaduukaar/opencli-ai-chats.git
cd opencli-ai-chats
node scripts/adapters.mjs link --review
node scripts/adapters.mjs link
opencli adapter check qwen-ai
opencli doctor
```

Войдите вручную в нужные сервисы. Лучше использовать отдельный профиль без несохранённых черновиков.

- **Один сервис:** вместо подключения всех пяти выполните `node scripts/adapters.mjs link qwen-ai`. Устанавливать зависимости внутри проекта не нужно.
- **Как это работает:** скрипт создаёт ссылки на [папки сервисов](clis/) в `~/.opencli/clis/` (в Windows — junction). Для отдельного профиля задайте `OPENCLI_CONFIG_DIR` в той же консоли для скрипта и OpenCLI. Скрипт не заменяет чужие ссылки и папки. Не перемещайте исходники после подключения. Локальные адаптеры имеют приоритет над одноимёнными встроенными командами.
- **Обновление и отключение:** проверьте изменения, затем выполните `git pull --ff-only`. Команда `node scripts/adapters.mjs unlink qwen-ai` удалит только ссылку на Qwen из этой копии. Без имени сервиса отключатся все пять. Перед подключением или отключением можно добавить `--review`.
- **Переход с 2.1:** после обновления до 2.2 подключите адаптеры по инструкции выше, даже если раньше пользовались установщиком. Только в 2.1 по-прежнему работает и `opencli plugin install github:maaduukaar/opencli-ai-chats`. Не совмещайте два способа в одной конфигурации. Сохраните локальные правки перед заменой старой установки.

## Сервисы

| Команда | Веб-чат | Параметры |
| --- | --- | --- |
| `alice-ai` | [Алиса AI](https://alice.yandex.ru/) | `--model auto` или `expert` |
| `deepseek-ai` | [DeepSeek](https://chat.deepseek.com/) | `--model standard` или `deepthink`, поиск `--search on` или `off` |
| `gigachat` | [GigaChat](https://giga.chat/) | `--model fast` или `reasoning`, до двух файлов |
| `kimi-ai` | [Kimi](https://www.kimi.ai/) | Точное имя модели, `--reasoning` проверяет выбранный уровень рассуждений |
| `qwen-ai` | [Qwen](https://chat.qwen.ai/) | Точное имя модели, `--thinking auto`, `fast` или `think` в русском интерфейсе |

Режим интерфейса не доказывает версию модели. Для отправки в Алису и DeepSeek нужно видимое окно Chrome в фокусе. Kimi и Qwen работают с указанными доменами, а не с `kimi.com` и `qianwen.com`.

## Работа с чатом

У всех пяти адаптеров есть команды `status`, `models`, `new`, `ask`, `read` и `continue`. Для выбора профиля укажите `--profile ALIAS` сразу после `opencli`.

```sh
opencli gigachat status -f json
opencli gigachat models -f json

# Предпросмотр без загрузки и отправки
opencli gigachat ask --new --model fast --prompt-file examples/prompt.txt --files "examples/schedule.md" --review -f json

# Реальная отправка документа и промпта
opencli gigachat ask --new --model fast --prompt-file examples/prompt.txt --files "examples/schedule.md" --out runs/answer.md -f json

# Подставьте полученный URL диалога. Новый запрос не отправляется.
opencli gigachat read --conv "CHAT_URL" --out runs/recovered.md -f json
```

- `--review` не загружает файлы и не отправляет запрос, но OpenCLI может открыть окно. **`--prepare-only` загружает файлы** и заполняет поле ввода без нажатия «Отправить».
- `--new` начинает новый диалог и может сбросить черновик. Для вопроса в существующем чате используйте `ask "Уточнение" --conv "CHAT_URL"` без файлов и смены режима.
- Несколько файлов: `--files "brief.md;source.docx"`. Для результата указывайте новый путь. Поле `copyMethod` показывает способ извлечения: при чтении со страницы часть оформления может потеряться.
- `continue` может отправить дополнительное сообщение. Автопродолжение отключено; `--auto-continue --max-continues 1` разрешает один дополнительный шаг.
- При тайм-ауте или `SUBMIT_UNCONFIRMED` сначала проверьте тот же диалог через `read --conv`. Подтверждение соглашений и CAPTCHA остаются за человеком.

## Если Qwen показывает два ответа

| `--comparison` | Что произойдёт |
| --- | --- |
| `manual` | По умолчанию выбор остаётся за вами. Нажмите нужную кнопку в Qwen и выполните `opencli qwen-ai read`. |
| `first` | Адаптер выберет «Ответ 1» и дождётся итогового сообщения. |
| `agent` | Агент сопоставит оба текста с заданием. Для автономных прогонов можно настроить отдельный оценщик. |

**Выбор отправляет предпочтение в Qwen**, а не просто скрывает окно. Команда `read` ничего не выбирает.

```powershell
# Настройка для текущего окна PowerShell
$env:OPENCLI_QWEN_COMPARISON = "agent"

# Параметр отдельного запроса имеет приоритет над настройкой окна
opencli qwen-ai ask "Объясни приливы в двух предложениях" --new --comparison first -f json
```

Без отдельного оценщика режим `agent` возвращает `COMPARISON_PENDING`, тексты и идентификатор пары. Агент выбирает вариант командой `opencli qwen-ai choose --pair ID --choice 2 -f json` (здесь 2 — пример), затем читает ответ через `read`. Если работаете в терминале без агента, используйте `choose --review` для просмотра пары, `choose --comparison first` для выбора первого ответа или [подключите оценщик](docs/commands.md#qwen-answer-selection). При смене пары старый идентификатор не сработает. Соглашения GigaChat к этой настройке не относятся.

## Навыки для агентов

В [коллекции](skills/) пять навыков по сервисам и [compare-ai-chats](skills/compare-ai-chats/SKILL.md) для сравнения. Из корня репозитория выполните `npx skills add . --list` для просмотра и `npx skills add .` для установки. Из опубликованной копии: `npx skills add maaduukaar/opencli-ai-chats`. Есть манифесты для Codex и Claude Code. Для работы скиллов адаптеры OpenCLI нужно установить отдельно.

Отправляйте только разрешённые к передаче данные. Не публикуйте логи, адреса приватных чатов и ответы без проверки. Офлайн-тесты не подтверждают работу текущего интерфейса сервисов.

[Команды](docs/commands.md) · [Безопасность](SECURITY.md) · [Участие в разработке](CONTRIBUTING.md) · [Apache-2.0](LICENSE)
