# Miishka DSH plugins

Плагины для DeepSeek Harness: голос, поиск, знания, учёт расхода, тема, работа с фото.

Сайт: https://miishka-ai.ru · Поддержать: https://github.com/sponsors/miishka

## Пакеты

- **[miishka-dsh-image-standardizer](https://www.npmjs.com/package/miishka-dsh-image-standardizer)** — Adds the image_standardize tool: batch-replace a portrait background with one color while keeping the face. Uses the paid image API when configured, otherwise a local Python fallback.
- **[miishka-dsh-knowledge](https://www.npmjs.com/package/miishka-dsh-knowledge)** — Adds the knowledge_search tool that queries a local DSHRAG index over all project folders and returns cited fragments with file paths. Requires the DSHRAG service on 127.0.0.1:8092.
- **[miishka-dsh-searxng-search](https://www.npmjs.com/package/miishka-dsh-searxng-search)** — Registers a web search provider backed by a local SearXNG instance and points DSH web search at it. Requires SearXNG reachable at 127.0.0.1:8080 with format=json enabled.
- **[miishka-dsh-theme](https://www.npmjs.com/package/miishka-dsh-theme)** — Overrides DSH theme tokens with the MIISHKA palette for light and dark modes.
- **[miishka-dsh-tts-host](https://www.npmjs.com/package/miishka-dsh-tts-host)** — Speaks every finished assistant message through a local TTS bridge at 127.0.0.1:8765/say. Tool-call steps are skipped. Requires the bridge service.
- **[miishka-dsh-usage-meter](https://www.npmjs.com/package/miishka-dsh-usage-meter)** — Records the token usage of every assistant message and adds a «Расход» conversation view with per-model totals and the AITunnel balance. Also exposes usage_report and tunnel_balance tools.
- **[miishka-dsh-voice](https://www.npmjs.com/package/miishka-dsh-voice)** — Голосовой режим «Советник»: кнопка микрофона в поле ввода DSH, распознавание через локальный мост и озвучка ответов.

## Установка

```bash
dsh plugin add <package-name>
```

После установки перезапустите DSH.

## Лицензия

MIT.
