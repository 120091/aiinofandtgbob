# Деплой Telegram-бота «Консилиум» на Vercel (24/7 бесплатно)

В репозитории уже готовы серверлесс-эндпоинты для круглосуточной работы бота через **Telegram Webhook**:

- `api/webhook.ts` — параллельно опрашивает **Gemini + Groq + Mistral + NVIDIA NIM** и сводит единый консенсус-ответ.
  - **Вход**: текст, фото (Gemini Vision), видео и кружки до 15 МБ (Gemini Video), голосовые/аудио (Groq Whisper → Gemini), PDF, DOCX, PPTX, TXT/код.
  - **Выход и команды**:
    - обычное сообщение — единый консенсус-ответ
    - `/full <вопрос>` — ответ каждой модели отдельно + итог арбитра
    - `/debate <вопрос>` — разбор расхождений между моделями
    - `/pptx <тема>` — готовая презентация `.pptx` (через `pptxgenjs`, без `ffmpeg`/LibreOffice)
    - `/voice <вопрос>` — голосовой аудиоответ (через `gemini-3.8-flash-lite-tts`, WAV)
    - `/file <запрос>` — готовый отчёт файлом `.md`
    - `/status` — проверка активных ключей на сервере
- `api/set-webhook.ts` — защищённый эндпоинт для однократной привязки Telegram Webhook.
- `api/_office.ts` — чтение `.pptx`/`.docx` и генерация `.pptx` на чистом JavaScript (работает на Vercel без системных утилит).
- `vercel.json` — настраивает таймаут `maxDuration: 60` для `api/webhook.ts`.

## Пошаговый запуск

1. **Создайте бота в Telegram**: `@BotFather` → `/newbot` → сохраните `TELEGRAM_BOT_TOKEN`.
2. **Выгрузите проект в GitHub**: нажмите кнопку GitHub в AI Studio.
3. **Импортируйте репозиторий в Vercel** (`vercel.com/new`):
   - Перейдите в **Settings → Environment Variables** и добавьте:
     - `TELEGRAM_BOT_TOKEN`
     - `TELEGRAM_WEBHOOK_SECRET` (ваш случайный пароль для защиты вебхука)
     - `GEMINI_API_KEY`
     - `GROQ_API_KEY`
     - `MISTRAL_API_KEY`
     - `NVIDIA_API_KEY`
   - Нажмите **Deploy**.
4. **Активируйте Webhook один раз** — откройте в браузере:
   ```
   https://ВАШ-ПРОЕКТ.vercel.app/api/set-webhook?secret=ВАШ_TELEGRAM_WEBHOOK_SECRET
   ```
   Ответ `"ok": true` означает, что бот запущен и работает постоянно.

## Что можно добавить позже

- Бесплатная генерация фото (`/img`): добавить ключ **Cloudflare Workers AI** (`FLUX.1 Schnell`).
- Генерация видео (MP4): на бесплатных тарифах доступна только сборка роликов через `ffmpeg` + картинки + TTS (для этого лучше подойдёт `bot.py` на Render/Railway/VPS).
