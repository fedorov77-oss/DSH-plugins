# Miishka Documents

Плагин для DeepSeek Harness: агент читает, проверяет и конвертирует документы без ручных Python-скриптов через PowerShell.

## Инструменты

```text
doc_read      путь или attachmentId → markdown или текст
doc_meta      тип, размер, страницы, листы, автор, дата — без чтения содержимого
doc_convert   md→docx, md→pdf, docx→pdf, xlsx→csv — результат в ~/.dsh/tmp/dsh-docs
img_ocr       текст и средняя уверенность через tesseract; без него — явная ошибка
```

Поддерживаются: DOCX, XLSX, PPTX, PDF, CSV, HTML, MD, TXT, PNG/JPG/WEBP (для OCR).

## Правила

- исходные файлы не изменяются никогда: sha256 до и после совпадает;
- запись только в `~/.dsh/tmp/dsh-docs`;
- лимиты: 50 МБ на файл, 200 страниц PDF, 100 000 строк XLSX;
- каждый вызов пишется в `~/.dsh/logs/docs-plugin.log`: путь, размер, длительность, результат;
- никакого тихого fallback: если OCR или конвертация невозможны, инструмент говорит это прямо.

## Вложения

Изображения в DSH приходят как часть сообщения (`image` с `attachmentId`). Плагин это не дублирует: `doc_read`, `doc_meta` и `img_ocr` принимают `sha256:<hex>` и читают объект из `~/.dsh/attachments/v1/objects/<xx>/<sha>`.

## Зависимости

Нужны `python-docx`, `openpyxl`, `python-pptx`, `pypdf` в том же Python, что использует DSH (по умолчанию — рантайм DSH).

OCR опционален: `tesseract` ищется в PATH, затем в `C:\Program Files\Tesseract-OCR`; языковые данные берутся из `TESSDATA_PREFIX`, по умолчанию `D:\Tools\Tesseract\tessdata` (там должны быть `rus.traineddata`, `eng.traineddata` и папка `configs`). Без OCR `img_ocr` возвращает ошибку с инструкцией.

## Версия и изменения

**1.0.0** — первая версия: чтение DOCX/XLSX/PPTX/PDF/CSV/HTML, метаданные, конвертация md→docx, md→pdf, docx→pdf (Word COM, Windows), xlsx→csv, OCR через tesseract.

## Лицензия

MIT.

## Изменения

### 1.0.4

- мост docs_bridge.py: приложение не может запускать Python на каждый запрос
- OCR ищет tesseract вне PATH и берёт локальный tessdata
