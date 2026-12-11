# CLAUDE.md

Этот файл автоматически читается Claude Code в начале каждой сессии.
Сюда складываем важный контекст проекта, чтобы он не терялся между окнами/сессиями VS Code.

> Как дополнять: просто попроси «запиши это в CLAUDE.md» или отредактируй файл вручную.

---

## Что за проект

**ImoGhid** — SaaS-платформа для риелторов Молдовы (и в перспективе других стран).

Стек: **Next.js 15 (App Router) · TypeScript · Tailwind CSS v4 · Prisma 6 · PostgreSQL 17**

Три главных модуля:
- **Ghidul tranzacției** — пошаговый маршрут сделки (8 шагов), анализ документов через Claude API
- **Anunțuri 999** — лента объявлений от собственников с 999.md
- **Instrumente** (как отдельная страница `/app/instrumente` больше НЕ существует — 308-редирект на `/app/acte`) — функции разнесены: **Creator Hub** (`/app/creator`, генератор контента/анонсов через Claude) и **Actele mele** (`/app/acte`, шаблоны .docx). CMA и PDF-отчёт — заглушки, к UI не подключены.

Референс дизайна и функционала: `docs/imoghid-v4.html` (открыть в браузере)

---

## Деплой и продакшн

- **Production URL:** https://imoghid.md (домен подключён к Vercel)
- **Vercel project:** `imoghid.vercel.app` (алиас того же деплоя)
- **Database:** Neon PostgreSQL, регион EU Frankfurt (`DATABASE_URL` в Vercel Environment Variables; локально — свой Postgres из `.env`)
- **Хостинг:** Vercel, авто-деплой из GitHub `akk1ma0-0/imoghid` (ветка `main`). Каждый push в `main` → новый production-деплой.
- **Build:** `prisma generate && (prisma migrate deploy || echo …) && next build`. `prisma generate` ОБЯЗАТЕЛЕН первым: Vercel кеширует `node_modules` и восстанавливает устаревший Prisma Client — без regenerate `next build` падает на новых полях схемы. `migrate deploy` non-blocking (если БД недоступна на build — деплой не падает).
- **Env на Vercel (Production):** `DATABASE_URL` (Neon, pooled), `AUTH_SECRET` (свой, не из локального `.env`), `ANTHROPIC_API_KEY`, `AUTH_TRUST_HOST=true`. Секреты только в Vercel, в репозитории их нет.
- **CyberSource, режим аутентификации REST:** `CS_AUTH_MODE` = `signature` (по умолчанию, если переменная не задана — HTTP Signature: `CS_KEY_ID` + `CS_SHARED_SECRET`) или `jwt` (ключ «REST – Certificate (P12)»: `CS_JWT_KEY_PEM_B64` — base64 от PKCS8 PEM приватного ключа, `CS_JWT_KID` — Key ID; `CS_SHARED_SECRET`/`CS_KEY_ID` не нужны). Общие: `CS_ENV` (`test`|`production`), `CS_MERCHANT_ID`. Test и Production — разные ключи (значения задаются отдельно по окружениям Vercel). В режиме jwt при отсутствующих или невалидных переменных запрос не уходит (ошибка конфигурации, без отката на signature). Значения ключей, JWT и base64 не логируются.
- **CyberSource request MLE (шифрование тел запросов, опционально):** `CS_MLE_REQUEST=true|false` (по умолчанию false) и `CS_MLE_REQUEST_CERT_PEM_B64` (base64 от PEM публичного сертификата CyberSource; Test и Production разные). Работает только при `CS_AUTH_MODE=jwt`, иначе ошибка конфигурации. При true без сертификата или с невалидным/просроченным запрос не уходит и не уходит открытым. Сертификат и JWE не логируются.
- **CyberSource response MLE (расшифровка ответов, опционально):** `CS_MLE_RESPONSE=true|false` (по умолчанию false), `CS_MLE_RESPONSE_KID` (Key ID ключа «REST – API Response MLE») и `CS_MLE_RESPONSE_KEY_PEM_B64` (base64 от PKCS8 PEM приватного ключа, секрет). Только при `CS_AUTH_MODE=jwt` (связка с `CS_MLE_REQUEST` не нужна — по SDK). Test и Production — разные ключи. Ключ и содержимое ответов не логируются.
- **reCAPTCHA v2 (опционально):** `RECAPTCHA_SECRET_KEY` (сервер) и `NEXT_PUBLIC_RECAPTCHA_SITE_KEY` (клиент, вшивается при сборке — после добавления нужен новый деплой). Включена, только если заданы обе; нет обеих — капча отключена; одна из двух — отказ и ошибка конфигурации в логе. Тип ключей — v2 «Checkbox»; в консоли reCAPTCHA должны быть домены `imoghid.md`, Preview (`*.vercel.app`) и `localhost`.
- **Стартовая страница:** корень `/` → `/app` → **`/app/cadastru` (Verificare imobil)** — первая вкладка меню.

---

## Правила использования Claude API

Действуют постоянно, во всех сессиях.

1. **Подтверждение тестовых вызовов.** Перед любым тестовым вызовом к Claude API
   (`anthropic.messages.create`) во время разработки — остановиться и спросить
   пользователя в формате:
   > «Хочу сделать тестовый вызов Claude API для проверки [что именно]. Примерная
   > стоимость: ~[X] токенов входных + ~[Y] токенов выходных = ~$[сумма]. Подтверждаете?»
   Делать вызов только после явного «да».
2. **Не передавать содержимое `.docx`-шаблонов** (и вообще больших файлов) в запрос к
   Claude — после извлечения это 20–30 КБ текста, модели не нужны для генерации анонса
   или заполнения форм. Заполнение шаблонов — детерминированно через docxtemplater, без LLM.
3. **Минимальный вход.** В каждый вызов — только системный промпт + реально нужные данные
   (Step 3: текст OCR документов; генератор анонса: тезисы из textarea). Без данных сделок/
   `ExtractedField`/шаблонов, если они не нужны конкретной операции.
4. **Системные промпты кешировать** в памяти при старте модуля, не читать файл на каждый
   запрос (генератор анонса — `ANUNT_SYSTEM_PROMPT` в `lib/tools-claude.ts`).
5. **Два места реальных вызовов:** Step 3 (`lib/claude.ts`) и генератор анонса
   (`lib/tools-claude.ts`). `/api/tools/generate-doc` Claude НЕ вызывает.

---

## Структура

```
app/                  # роуты (App Router)
  (auth)/             # группа: login, register, subscribe + auth.css, BrandPanel
  app/                # защищённая зона (требует активной подписки)
    layout.tsx        # topbar + SessionProvider; imoghid.css (дизайн v4)
    objects/          # «Obiectele mele» — карточки транзакций
    transactions/new, transactions/[id]   # маршрут сделки (8 шагов)
    _components/flow/ # TransactionFlow, StepNav, RightRail, steps/Step1..8
  api/                # API-роуты (route handlers)
    auth/[...nextauth]/route.ts   # NextAuth handlers
    auth/register/route.ts        # регистрация + bcrypt + инвайт
    subscribe/route.ts            # активация плана / инвайта
    transactions/...              # CRUD + documents/analyze/owners/checklist/calculation
    health/route.ts, users/route.ts
  layout.tsx, page.tsx, globals.css
auth.ts               # NextAuth: провайдер Credentials (Prisma + bcrypt)
auth.config.ts        # edge-safe конфиг + колбэки (authorized/jwt/session)
middleware.ts         # защита /app/* (matcher)
types/next-auth.d.ts  # аугментация Session/User/JWT (id, plan, planActive)
components/           # Button.tsx, Providers.tsx (SessionProvider)
lib/                  # prisma, utils, plan, invite, steps, transaction-auth,
                      # calc (калькуляторы), claude (анализ), analyze/, checklist/
prisma/               # schema.prisma, seed.ts, migrations/
docs/                 # imoghid-v4.html, imoghid-auth.html — референсы UI/UX
```

---

## Команды

```bash
npm run dev              # дев-сервер → http://localhost:3000
npm run build            # прод-сборка
npm run prisma:migrate   # создать+применить миграцию
npm run db:seed          # заполнить тестовыми данными
npm run prisma:studio    # GUI для БД
```

---

## ⚠️ Важно: окружение установлено вручную (нет brew/системных сервисов)

На этой машине не было Node.js, npm, PostgreSQL, Docker. Всё поставлено вручную:

- **Node.js v24.16.0 LTS** → `~/.local/node-v24.16.0-darwin-arm64/` (PATH прописан в `~/.zshrc`)
- **PostgreSQL 17.10** (self-contained бинарники Zonky) → `~/.local/pgsql/`, данные в `~/.local/pgsql/data/`
  - Минимальный набор: есть только `initdb`, `pg_ctl`, `postgres`. **Нет `psql`/`createdb`** — БД создаёт сам Prisma.

### PostgreSQL НЕ запускается автоматически. После перезагрузки Mac:

```bash
# запустить:
~/.local/pgsql/bin/pg_ctl -D ~/.local/pgsql/data -l ~/.local/pgsql/data/server.log -o "-p 5432" start
# остановить:
~/.local/pgsql/bin/pg_ctl -D ~/.local/pgsql/data stop
```

Если `npm run dev` падает с ошибкой подключения к БД — скорее всего Postgres не запущен.

---

## Аутентификация (NextAuth v5 + bcrypt)

- **Провайдер:** Credentials (email + пароль), стратегия сессии — **JWT**. Секрет — `AUTH_SECRET` в `.env`.
- **Форма сессии:** `session.user = { id, email, name, plan, planActive }`. Типы в `types/next-auth.d.ts` (аугментация `next-auth` и `@auth/core/jwt`).
- **Регистрация** `POST /api/auth/register` — валидация (пароль ≥8 + заглавная + цифра), `bcrypt.hash` (10 раундов), создание `User` с `plan=BASIC`. Валидный `inviteCode` → план кода (PRO) + `planActivatedAt=now`, инкремент `usedCount` (всё в одной транзакции).
- **Активная подписка:** `planActivatedAt != null` и (нет `planExpiresAt` или он в будущем). Хелпер `isPlanActive()` в `lib/plan.ts`. Новый пользователь без инвайта — **неактивен**, пока не выберет план на `/subscribe`.
- **Защита маршрутов:** `middleware.ts` (matcher `/app/:path*`) → колбэк `authorized` в `auth.config.ts`: нет сессии → `/login`; неактивная подписка → `/subscribe`.
- **`POST /api/subscribe`** (нужна сессия) — активирует `{ plan }` или `{ inviteCode }`. После вызова клиент делает `useSession().update({ plan, planActive })`, чтобы обновить JWT. ⚠️ Реальной оплаты Stripe пока нет — план активируется напрямую.
- **Edge-safe разделение:** `auth.config.ts` без Prisma/bcrypt (используется в middleware), полный `auth.ts` с провайдером — в Node runtime. Не импортировать Prisma в middleware.
- **Сид-данные** (`npm run db:seed`): инвайт `IMOTEST2025` (PRO, maxUses 50); `admin@imoghid.md` / `Admin1234` (ADMIN, PRO); `demo@imoghid.md` / `Demo1234` (агент, BASIC активен).

---

## База данных

- Подключение в `.env`: `DATABASE_URL` → `localhost:5432`, база `my_next_app`
- Креды: пользователь `postgres`, пароль `postgres` (локальная разработка)
- ORM: Prisma 6, схема в `prisma/schema.prisma`
- Конфиг Prisma вынесен в `prisma.config.ts` (блока `prisma` в `package.json` больше нет). `.env` грузится через `import "dotenv/config"` в этом файле.
- Схема ImoGhid применена (миграция `imoghid_init`); старые модели `User`/`Post` удалены.

### Ключевые решения по БД:

**Подписки:**
- 2 плана: `BASIC` ($10/мес) и `PRO` ($30/мес). Бесплатного доступа нет.
- PRO выдаётся вручную через Prisma Studio (`plan = 'PRO'`) или через `InviteCode`
- Инвайт-коды создаёт администратор, тестировщики вводят при регистрации

**Объявления 999.md (модуль Anunțuri 999, страница `/app/listings`):**
- **Сейчас — моковые данные** из `lib/listings-mock.ts` (10 объявлений; структура совпадает с моделью `Listing999`). 3 агентства (`isOwner=false`), 1 в чёрном списке, 2 со сниженной ценой.
- **Реальный парсер 999.md подключается через `lib/listings-service.ts → getListings(filters)`** — меняется ТОЛЬКО эта функция; API-роуты (`GET /api/listings`) и UI не трогаются.
- **Частота обновления:** планируется каждые 5 минут через cron job.
- **Телефоны продавцов платформа НЕ хранит** — только в `SavedListingContact` по инициативе риелтора (`POST/DELETE /api/listings/[id]/contact`), видны только владельцу (фильтр по `userId`). FK требует строку `Listing999` — она материализуется upsert'ом при сохранении контакта (с реальным парсером объявления уже будут в БД).
- Чёрный список: пока флаг встроен в мок (`blacklist`); реальный парсер вычислит по SHA-256 телефона из `BlacklistReport`.
- Хранятся постоянно (нужны для CMA и истории цен); архивация через `pg_cron` (>6 мес → `listing_999_archive`). Индексы на `(sector, listingType, isOwner, isActive)` и `priceEur`.

**Безопасность и приватность:**
- Телефоны в чёрном списке хранятся как SHA-256 хеш — никогда plaintext (Legea 133/2011)
- Контакты агента (телефон/заметка на объявлении) видны только ему — `WHERE userId = currentUser.id` везде
- Агентство пока = строка `agencyName` у пользователя (таблица `Agency` — в v2)

**Тип сделки Schimb (обмен):**
- Поле `objectIndex` (1 или 2) на таблицах: `TransactionDocument`, `ExtractedField`, `TransactionFlag`, `PropertyOwner`
- В шагах 2, 3, 4 интерфейс делится на два столбца по объектам

---

## Бизнес-правила (критически важны для логики)

- **Платформа подсказывает, не решает** — дисклеймер на каждом экране, никогда не писать «документы в порядке» как окончательный вывод
- **PDF-отчёт** — только план PRO
- **Генератор объявлений (AI)** — только план PRO
- **CMA (аналитика рынка)** — только план PRO
- **Лимиты анализа документов (шаг 3):** BASIC — 30 анализов/мес, PRO — 100/мес. Счётчик `User.analysisCount` + `User.analysisCountResetAt` (месячный сброс по календарному месяцу). Перед `POST /api/transactions/[id]/analyze`: если `analysisCountResetAt` в прошлом месяце → сброс в 0; если лимит достигнут → **429** с сообщением на румынском; иначе инкремент и анализ. Лимиты в `lib/analysis-limits.ts`. Текущее использование — `GET /api/analysis-usage`; в UI шага 3 показывается «Analize utilizate: X / Y» (серый текст под заголовком).
- **LegalRule** — правила хранятся в БД, не в коде. При изменении закона редактируется запись в таблице `legal_rules`, деплой не нужен
- **8 шагов маршрута сделки:** DATE_OBIECT → INCARCARE → VERIFICARE_ACTE → COPROPRIETARI → LISTA_NOTAR → PLATI → RAPORT → PROGRAMARE_ASP
- **Статусы объекта** (`Transaction.status`, enum `TransactionStatus`): ACTIVE/WAITING/DONE/ARCHIVE — вкладки «Obiectele mele» (În lucru / În așteptare / Finisate / Arhivă). Меняются кнопками на карточке (PATCH `{status}`); шаг 8 ставит DONE. Цвета: active=зелёный, waiting=жёлтый, done=синий, archive=серый.
- **Schimb (2 объекта):** на шагах 1–4 интерфейс делится на Obiect 1 / Obiect 2; objectIndex 1/2 в документах/полях/флагах/анализе Claude. У `Transaction` отдельных колонок под Obiect 2 нет (адрес/кадастр объекта 2 на шаге 1 — UI-уровень); основной объект = Obiect 1.
- **Типы сделок:** VANZARE_CUMPARARE · DONATIE · SCHIMB · ALT_TIP
- Язык интерфейса: румынский (основной), русский (переключение)

---

## Модуль «Verificare imobil» (`/app/cadastru`)

Отдельная вкладка (первая в меню, перед «Ghidul tranzacției»), по дизайну `docs/imoghid-v4.html` (#viewCadastru). Название модуля — «Verificare imobil» (URL остался `/app/cadastru`). Порядок меню (актуальный навбар, `Topbar.tsx`): Verificare imobil · Crează Dosar · Obiectele mele · Actele mele · Creator Hub · Anunțuri 999.

- **Данные моковые** (как 999): `lib/cadastru-service.ts` (`CAD_RECORDS`, `CAD_BUILDINGS`, `CAD_ADDR_INDEX`). Реальный API ASP/Acces-Web подключается заменой **только** `lookupCadastru()`/`getRecordByCad()`.
- `POST /api/cadastru/lookup { query }` → `record`/`picker` (200) или `fallback` (404). Логика: точный кадастровый номер → запись; адрес с/без квартиры → запись или picker; квартира не в здании → picker; адрес не найден → 404 fallback (ручной портал e-Cadastru).
- Страница: 2-колоночный grid (`.cad-shell` — **display:grid**, не block), trace агента, picker квартир, fallback, карточка результата с 3 флагами (Alte drepturi reale / Notări / Interdicții, зелёный «Nu există» / красный «Există»), empty-state. Правая панель: «Cum funcționează», «Acte normative», «Legendă semnale».
- **Связь с маршрутом:** «Creați dosarul» → редирект на `/app/transactions/new?from=cadastru&address=…&cad=…`. На шаге 1 показывается синяя плашка «Date completate din verificarea cadastrului» и предзаполняются адрес + кадастровый номер. Прямой заход на `/app/transactions/new` — обычная пустая форма без плашки.

---

## Модуль «Ghidul tranzacției» (маршрут сделки)

Реализован по дизайну `docs/imoghid-v4.html`. Все данные привязаны к `userId` сессии.

- **Страницы:** `/app/objects` (карточки), `/app/transactions/new` (создание с шага 1), `/app/transactions/[id]?step=N` (8 шагов). `/app` → redirect на `/app/objects`.
- **Оркестратор:** `app/app/_components/flow/TransactionFlow.tsx` (клиент) — левое меню шагов, main, правый rail. При переходе между шагами PATCH'ит `currentStep` в БД → «Deschide ghidul» открывает на сохранённом шаге.
- **Навигация шагов:** карточки «Pasul următor» в правой панели НЕТ; под контентом каждого шага — кнопки «← Pasul anterior» (disabled на шаге 1) и «→ Pasul N» (без названия шага); на шаге 8 второй кнопки нет (только «anterior»). Правый rail — только «Acte normative» (9 законов, включая Legea freelancerilor) + дисклеймер.
- **Шаги ↔ enum:** `lib/steps.ts` (`TransactionStep` ↔ числа 1–8).
- **Шаг 3 (анализ):** `POST /api/transactions/[id]/analyze` — `lib/claude.ts` зовёт `claude-sonnet-4-6` при заданном `ANTHROPIC_API_KEY` (PDF/image-блоки + structured JSON), иначе **детерминированный stub**. Извлекает поля → `ExtractedField`; детерминированные флаги (`lib/analyze/flags.ts`): AREA_MISMATCH(red), NOT_ACTUALIZED(amber), PRIVATIZARE_CERT(amber), LEGAL_ENTITY_SELLER(«orange»=amber+код), NO_ENCUMBRANCE(green); посев `PropertyOwner`. Идемпотентно. Для SCHIMB — per `objectIndex` (1/2, две колонки).
- **FlagSeverity:** только RED/AMBER/GREEN (без миграции); «оранжевый» вид задаётся по `code` в UI (`flagPresentation`).
- **Шаг 5 (чеклист):** генерируется из dealType+флагов (`lib/checklist/catalog.ts`); legalRef из таблицы `LegalRule` (сидируется).
- **Шаг 6 (калькуляторы):** `lib/calc.ts` — единый источник для фронта и `POST .../calculation` (налоги VC/донация/обмен, нотариат Legea 271/2003, ипотека).
- **Файлы (шаг 2):** хранятся в **Vercel Blob**. Браузер грузит файл **напрямую** в Blob (`@vercel/blob/client` `upload()`) — минуя 4.5 МБ-лимит тела serverless-функции и read-only ФС Vercel. Поток: (1) `POST /api/transactions/[id]/documents/blob` (`handleUpload`, проверка сессии+владения, выдаёт подписанный токен); (2) клиент грузит файл в Blob; (3) `POST /api/transactions/[id]/documents` с метадатой `{ blobUrl, fileName, fileSize, mimeType, objectIndex }` создаёт `TransactionDocument` (`fileUrl` = полный https-URL Blob). Нужен `BLOB_READ_WRITE_TOKEN` в env (локально и в Vercel). Клиент валидирует ≤15 МБ; роут — ≤20 МБ. `lib/claude.ts` тянет файлы по URL (`fetch`) для анализа; legacy локальные пути (`/uploads/...`) ещё поддерживаются. DELETE транзакции чистит блобы (`del()`).
- **Сканы PDF:** PDF уходят в Claude как нативные `document`-блоки — Claude сам OCR'ит отсканированные PDF/изображения. Отдельная растеризация (pdf2pic/poppler) НЕ нужна и не используется (на Vercel недоступна). Если часть скана нечитаема — Claude добавляет `escalations`, и шаг 3 показывает флаг `SCAN_PARTIAL` («Unele câmpuri nu au putut fi citite…»).
- **Заглушки (как в дизайне):** PDF-отчёт шаг 7 (PRO-gate, BASIC → upsell), «Acord de avans» шаг 5, вкладки Anunțuri/Instrumente в topbar.

---

## Модуль «Admin» (`/app/admin`)

Служебная панель администратора. Доступ **только `session.user.role === 'ADMIN'`** (enum `UserRole`: AGENT/ADMIN).

- **Гард страницы:** серверный компонент `app/app/admin/page.tsx` — `auth()`, при `role !== 'ADMIN'` → `notFound()` (404, чтобы не раскрывать существование панели). Гард API: `lib/admin-auth.ts → requireAdmin()` (401 без сессии, 403 не-админ).
- **Role в сессии:** прокинут через `auth.ts` (authorize возвращает `role`), `auth.config.ts` (jwt/session колбэки), `types/next-auth.d.ts` (Session/User/JWT). ⚠️ Существующие JWT без `role` — нужно перелогиниться.
- **Topbar:** кнопка «⚙️ Admin» (`.admin-btn`, фиолетовый стиль, отдельно от nav) рендерится в JSX **только если** `isAdmin` (не скрыта через CSS). На мобильном — только шестерёнка.
- **Разделы (клиент `AdminPanel.tsx`, табы):** (1) **Utilizatori** — таблица User (email, имя, план, дата рег., кол-во транзакций, статус Activ/Blocat) + кнопки сменить план (BASIC↔PRO) и заблокировать/разблокировать; (2) **Tranzacții** — все сделки всех агентов с фильтром по агенту и статусу (клиентская фильтрация); (3) **Statistică** — кол-во пользователей, активных сделок, вызовов Claude API за текущий месяц и их стоимость.
- **Действия:** `PATCH /api/admin/users/[id]` `{ plan?, isBlocked? }` — смена плана (если `planActivatedAt=null`, активирует сейчас) и блокировка (`isBlocked`+`blockedAt`). Админ **не может заблокировать себя** (400). После действия — `router.refresh()`.
- **Блокировка:** поля `User.isBlocked`/`blockedAt` (миграция `add_user_blocked`). Заблокированный аккаунт не проходит `authorize` (login отклоняется). Существующие сессии живут до истечения JWT.
- **Стоимость Claude (`lib/admin-stats.ts`):** генерация анонса — точно по токенам из `AnuntGeneration` (sonnet-4-6 $3/$15 за 1M); анализ документов — **оценка** (токены по-вызовно не логируются, есть только счётчик `User.analysisCount`), средние в `EST_ANALYSIS_TOKENS`. Итог помечен как «estimat».

---

## Профиль и уведомления (`/app/profile` + колокольчик)

- **`/app/profile`** (auth) — серверный гард (`auth()` → redirect `/login`), данные из БД → клиент `ProfilePanel`. Клик на имя в топбаре ведёт сюда. 5 секций:
  - **Profil** — Nume (`User.name`), Agenție/Companie (переиспользует **`User.agencyName`**), Telefon (переиспользует **`User.phone`**); email read-only. `PATCH /api/user/profile` `{name?, agentie?, telefon?, notifLegislatie?}` (agentie→agencyName, telefon→phone). ⚠️ Отдельных `agentie`/`telefon` колонок НЕ добавляли — используются существующие.
  - **Parolă** — `PATCH /api/user/password` `{currentPassword,newPassword,confirmPassword}`: проверка текущего (bcrypt), совпадение, мин. 8 символов.
  - **Abonament** — план из `session.user.plan`, дата reînnoire — **hardcoded заглушка** (`RENEWAL_DATE`), прогресс-бар = `effectiveUsed`/`analysisLimit` (BASIC 30 / PRO 100), «Schimbați planul» → alert «în curând».
  - **Notificări** — toggle `User.notifLegislatie` (через `PATCH /api/user/profile`, оптимистично).
  - **Zonă periculoasă** — «Ștergeți contul» → `confirm()` → `DELETE /api/user` (удаляет все данные в FK-безопасном порядке + blob-файлы `del()`, каскады транзакций) → `signOut({callbackUrl:"/login"})`.
- **Уведомления:** модель `Notification` (id, userId, title, body, createdAt, readAt?; `onDelete: Cascade`; миграция `add_notifications` + колонка `notifLegislatie`). Создаются вручную (seed/БД), авторассылки нет. Колокольчик `NotifBell` в топбаре (слева от «Informații utile»): дропдаун 340px, синяя точка=непрочитано/серая=прочитано, красный бейдж с числом непрочитанных, «Marchează toate citite». Эндпоинты: `GET /api/notifications` (последние 20 + unreadCount), `PATCH /api/notifications/[id]/read`, `PATCH /api/notifications/read-all`. Логика дропдауна (toggle + клик-снаружи) — как у `InfoMenu`.

---

## Инструменты (Creator Hub + Actele mele)

⚠️ Единой страницы «Instrumente» (`/app/instrumente`) **больше нет** — в `next.config.ts` стоит 308-редирект `/app/instrumente → /app/acte`. Бывшие 4 карточки разнесены/сняты:

1. **Generare anunț** — теперь через **Creator Hub** (`/app/creator`, пункт навбара). Выбор платформы «999.md» → `POST /api/tools/creator` → вызывает `generateAnunt(input, "ro"|"ru")` из `lib/tools-claude.ts` (тот же кешированный промпт `docs/templates/anunt-generator-prompt.md`, в запрос только промпт+тезисы). Роут гейтится `requirePaidAccess()`. Отдельный старый роут `/api/tools/generate-anunt` **удалён** (был orphaned, не подключён к UI).
2. **Acte / Contracte** — теперь это модуль **«Actele mele»** (`/app/acte`). Шаблоны `.docx` с тегами `{tag}` (`docs/templates/`); заполнение → `POST /api/tools/generate-doc { templateName, data }` → **docxtemplater** (`pizzip`+`docxtemplater`, `lib/templates.ts`), незаполненные → `____________` (nullGetter), серверные конверсии чисел/дат (`lib/ro-words.ts`). **БЕЗ Claude** (детерминированно), гейт `requireSession()`.
3. **Analiză de piață (CMA)** — **к UI не подключена.** Demo-роут `GET /api/tools/cma` **удалён** (orphaned). Функция `getCmaStats()` осталась в `lib/listings-service.ts` как swap-point на B2B-данные 999.md, но сейчас нигде не вызывается (dead до появления CMA-страницы).
4. **Raport pentru client (PDF)** — заглушка, к UI не подключена.

Реальные Claude-вызовы в этой зоне — только генерация анонса через Creator Hub (`/api/tools/creator`). Заполнение шаблонов — без Claude.

---

## Claude API (AI-функции)

> Единый источник правды по правовой логике и промптам — `docs/imoghid-reference.md` (заменил `инструкция_по_анализу_документов.txt` и `georgii-step3-prompt.md`). Системный промпт Step 3 = **Секция 3** этого файла (читается `lib/claude.ts` → `loadSystemPrompt()` по маркерам `## 3.`…`## 4.`). Логика автозаполнения шаблонов — Секция 4.
> **Claude-вызовы:** (1) Step 3 — анализ документов (`lib/claude.ts`); (2) Creator Hub — **генерация контента/анонса** (`lib/tools-claude.ts` → `/api/tools/creator`, `anunt-generator-prompt.md`). Заполнение шаблонов Actele mele — БЕЗ Claude (docxtemplater, детерминированно). Промпт `document-fill-prompt.md` оставлен как референс §4, но больше не вызывается. У Claude-вызовов свой системный промпт и stub-fallback без ключа.


- Используется для: OCR и анализ документов (шаг 3), генератор объявлений (Creator Hub)
- Модель: `claude-sonnet-4-6`
- Клиент в: `lib/claude.ts`
- Мониторинг токенов: сохранять `inputTokens` и `outputTokens` в `AnuntGeneration`
- Промпты для анализа документов берутся из таблицы `LegalRule` (не хардкод)

---

## Выбор платёжного провайдера (`lib/payment-provider.ts`)

- `PAYMENT_PROVIDER=cybersource` → поток CyberSource открыт **всем** пользователям. Не задан или другое значение → легаси VictoriaBank для всех (до настройки env на проде ничего не меняется).
- `CS_BETA_ONLY=true` возвращает прежнее ограничение: CyberSource только для ADMIN и e-mail из `CS_BETA_EMAILS`. По умолчанию выключен.
- Правила вне флагов (в `/api/payments/start`, `app/app/checkout/page.tsx`, `/api/payments/cs/capture-context`): владелец своей подписки CyberSource (личной или агентской) пускается в CyberSource всегда; смена личного плана при подписке CyberSource — только через CyberSource; докупка мест агентства (`AGENCY_TOPUP`) — **всегда** CyberSource, не зависит от `PAYMENT_PROVIDER`/`CS_BETA_ONLY`; без агентской подписки CyberSource докупка недоступна (сообщение + поддержка, VictoriaBank не используется). «O accesare» (`SINGLE_ACCESS`) и sobre-limit (`OVERAGE`) — разовые платежи CyberSource без сохранения карты при включённом CS (иначе прежний VB-путь как запасной). Waitlist (`WAITLIST_MODE`/`WAITLIST_BYPASS_EMAILS`) от провайдера не зависит.

---

## Журнал решений

- 2026-06-16: Инициализирован проект, окружение установлено вручную, миграция `init` применена, API проверены (health/users работают)
- 2026-06-16: Спроектирована схема БД (17 таблиц) — заменить старые модели User/Post на схему ImoGhid из `docs/imoghid-v4.html` и `prisma/schema.prisma`
- 2026-06-16: Применена схема ImoGhid (миграция `imoghid_init`, БД сброшена). Конфиг Prisma перенесён из `package.json` в `prisma.config.ts`.
- 2026-06-17: Реализована аутентификация — NextAuth v5 (Credentials + JWT) + bcrypt: регистрация с инвайт-кодами, защита `/app/*` по активной подписке, страницы login/register/subscribe по `docs/imoghid-auth.html`. Проверено end-to-end.
- 2026-06-17: Реализован модуль «Ghidul tranzacției» (8 шагов) + «Obiectele mele» по `docs/imoghid-v4.html`. Анализ документов через Claude (`claude-sonnet-4-6`) с stub-fallback. Проверено end-to-end (VC + SCHIMB): create → upload → analyze (flags) → owners → checklist → calc → completedAt.
- 2026-06-17: Добавлены лимиты анализов (BASIC 30 / PRO 100 в месяц) с месячным сбросом + UI-счётчик; добавлен `ANTHROPIC_API_KEY` в `.env` (реальный Claude).
- 2026-06-17: Реализован модуль «Anunțuri 999» (`/app/listings`) с моковыми данными (`lib/listings-mock.ts`) через swap-слой `lib/listings-service.ts`. Приватные контакты `SavedListingContact` (только владелец). Готов к подключению реального парсера без переписывания UI/API.
- 2026-06-17: Модуль «Verificare cadastru» вынесен в отдельную вкладку `/app/cadastru` (первая в меню). Моковый поиск через `lib/cadastru-service.ts` (`lookupCadastru`), `POST /api/cadastru/lookup`. «Creați dosarul» → префилл шага 1 (адрес+кадастр) с синей плашкой. Шаг 1 Ghidul больше не содержит поиск по кадастру.
- 2026-06-18: Аудит-проход по `docs/imoghid-v4.html`: навигация шагов «Pasul următor» (карточка справа) → кнопки «← Pasul anterior / → Pasul N» под контентом; nav-btn 16px/тёмная активная плашка. (draft-бейдж «SCHIȚĂ v0.4» добавляли, затем убрали по просьбе.)
- 2026-06-19: Правки UI по `docs/imoghid-v4.html`: `.law-tag` 11px/ink2; шаг 1 — 3 необязательных поля (suprafață/destinație/valoare evaluare; колонки в Transaction, миграция `add_object_optional_fields`; сохраняются в POST/PATCH; префилл из БД или Verificare imobil); шаг 4 — `.owner-ava` скрыт; шаг 5 — подписи без «încărcat/lipsește» (карта `CHK_HINT`), Procură «După caz» в обеих частях (Partea 2 получила Procură); правая панель — блок контакта (Liudmila Popovscaia) + QR `/qr-liudmila.png`.
- 2026-06-19: Правки UI по `docs/imoghid-v4.html`: stepNav «→ Pasul N» без названия, на шаге 8 только «anterior»; поля ввода 13.5px; `.disclaimer` = стиль `.rules-bd p` (13.5px/ink3/400); добавлена «Legea freelancerilor»; убрано слово «Premium» (PDF-отчёт); топбар показывает имя пользователя + инициалы из реального имени (не хардкод «IA»).
- 2026-06-19: Оптимизация Claude API в Instrumente: заполнение шаблонов (`/api/tools/generate-doc`) — без Claude (docxtemplater); генератор анонса переименован в `/api/tools/generate-anunt`, системный промпт кешируется при старте, в запрос только промпт+тезисы. `{contract_an}` → полный год (4 цифры, шаблон исправлен). Добавлен раздел «Правила использования Claude API» (подтверждение тестовых вызовов, не слать .docx, кешировать промпты).
- 2026-06-19: Flow «Completați →» переведён на **docxtemplater** (`pizzip`+`docxtemplater`, убраны `mammoth`/`docx`): две модалки с формами (поля 1:1 с дизайном), теги `{tag}` в шаблонах, серверные конверсии чисел прописью и даты (`lib/ro-words.ts`), незаполненные → `____________`, предзаполнение из сделки. Заполнение шаблонов теперь без Claude.
- 2026-06-19: Реализован модуль «Instrumente» (`/app/instrumente`, 4 карточки). Второй тип Claude-вызова (заполнение .docx-шаблонов, `lib/tools-claude.ts` + `mammoth`/`docx`). Источник промптов/правовой базы консолидирован в `docs/imoghid-reference.md` (Step 3 = §3); старые `georgii-step3-prompt.md` и `инструкция_…txt` удалены. Проверено e2e (anunț, fill с подстановкой данных и сохранением `____`, .docx-генерация, CMA).
- 2026-06-18: Пакет из 12 правок по `docs/imoghid-v4.html`: модуль переименован «Verificare cadastru»→«Verificare imobil»; 999 перемещён в конец меню; заголовки карточек 13.5px/ink; убран «Alt tip» (шаг 1); загрузка файла контракта (шаг 1); Schimb на шаге 1 = 2 карточки Obiect 1/2 + «Verifică obiect →»; шаг 5 «Partea 1/2», убрана кнопка acord de avans; шаг 6 Schimb — метки Obiect 1/2 + чекбокс sultă; «Obiectele mele» — статусы ACTIVE/WAITING/DONE/ARCHIVE (миграция `add_transaction_status`), кнопки смены статуса, убраны «Vizionări» и таб «Selectate».
- 2026-08-11: Чистка orphaned-кода после снятия модуля «Instrumente». Удалены неиспользуемые роуты `app/api/tools/generate-anunt/route.ts` (был защищён `requirePaidAccess`, но ни одна страница на него не ссылалась — генерация анонса идёт через Creator Hub → `/api/tools/creator`) и `app/api/tools/cma/route.ts` (`getCmaStats` не вызывался нигде в UI; сама функция оставлена в `lib/listings-service.ts` как swap-point, сейчас dead). В `next.config.ts` tracing-include для `anunt-generator-prompt.md` **перенесён** с удалённого `/api/tools/generate-anunt` на реальный `/api/tools/creator` (файл читается по `process.cwd()`-пути в `lib/tools-claude.ts`, nft не трассирует автоматически — раньше include висел на мёртвом роуте, т.е. live-путь мог использовать fallback-промпт). Актуализированы описания модуля «Instrumente» в этом файле. `lib/tools-claude.ts` (`generateAnunt`) НЕ тронут.
- 2026-11-17: Усиление кадастра по ответу AGE (ветка `mconnect-hardening`): (1) журнал `CadastruCheck` (requestId ↔ userId ↔ кадастровый номер ↔ исход ↔ попытки ↔ время; без FK, переживает удаление аккаунта; хранится 12 мес., очистка в cron `reset-usage`); (2) пустой `Rights` = «Nu există date privind drepturile patrimoniale; comandați extrasul oficial», а не «Nu există» (`CadRecord.rightsNoData`, handoff `drepturiFaraDate`); (3) retry в приложении: до 2 повторов (1 с, 3 с) только для TIMEOUT/UNREACHABLE/5xx без кода, бюджет 25 с, `maxDuration=30`, rid повторов `<uuid>-2/-3`. Коннектор живёт на VPS (не в репозитории): патч `docs/mconnect-connector-patch.diff` + `.md` (признаки true/false/null, `RightsPresent`, не более 2 параллельных запросов к AGE).
- 2026-11-17: Журнал аудита (ветка `audit-journal`): `/app/admin/jurnal` + XLSX-выгрузки — **только ADMIN** (`requireAdmin`; роль AUDITOR отменена: значение осталось в enum `UserRole` как «reserved, unused» — удалить значение из Postgres enum нельзя; прав не даёт). Таблицы `audit_events` (LOGIN / LOGIN_FAILED только для существующего пользователя / ADMIN_ACTION: план, блокировка, удаление, agency, CS/VB-операции / EXPORT; без IP, user-agent, паролей и введённого email; для удалённого пользователя только id) и `usage_events` (пишутся в `consumeUsage`/`reserveUsage`, включая безлимит и ADMIN; возврат резерва → `releasedAt`). Срок хранения 12 мес. (`AUDIT_RETENTION_MONTHS`), очистка в cron `reset-usage` отдельными try. jwt-колбэк берёт `role` и `isBlocked` из БД на каждом запросе (блокировка/понижение действуют сразу). Решения о доступе к `/app/*` вынесены в чистую `lib/auth-access.ts`. Выгрузка: `xlsx-js-style`, лимит 10 000 строк, экранирование формул, без записи EXPORT файл не отдаётся. Дни отчётов — по Europe/Chisinau.
- 2026-11-19: Юридические тексты платежей v2 (ветка `legal-texts-v2`; 2026-11-24 применена финальная редакция юриста раздела «Plată și rambursare», дубль «Politica de returnare» удалён, конфликт закрыт): `lib/legal-content.ts` правится вручную (генератор из .docx снят); единая обязательная галочка оплаты (`SERVICE_CONSENT_TEXT`/`SERVICE_CONSENT_VERSION` в `lib/recurring-consent.ts`, компонент `ServiceConsentLabel`) для CyberSource и всех VB-роутов, сервер: 400 без галочки, 409 при устаревшей версии (`lib/service-consent.ts`); запись в `RecurringConsent.serviceTextVersion` (разовые VB: `textVersion="ONE_TIME"`); `PAYMENT_RETENTION_YEARS = 6` (`lib/payment-config.ts`; автоудаления платежей нет); id на h2 (`legalSlug`). Галочка (v `2026-11-24.ro.v1`): «…accept Condițiile de plată, Termenii de returnare și Termenii publicați pe site»; первые две ссылки → `/termeni#plata-si-rambursare`. Grace после неоплаты: «accesul se păstrează 5 zile după sfârșitul perioadei plătite».
- 2026-11-26: CyberSource для всех (ветка `cs-for-all`): при `PAYMENT_PROVIDER=cybersource` провайдер открыт всем; бета-ограничение (ADMIN + `CS_BETA_EMAILS`) включается флагом `CS_BETA_ONLY=true`. Исключения по агентствам и подпискам CyberSource не менялись.
- 2026-11-26: Тексты записи платежей (ветка `contract-requirements`, одобрены юристом): Politică (абзац «Evidența plăților») и Termeni («Ștergerea contului») перечисляют имя, телефон, e-mail, IP плательщика, описание услуги и номер заказа; хранение 6 лет, снимок не обновляется при смене профиля, при автосписании IP не пишется. Даты Politică и Termeni → 26.11.2026. `SERVICE_CONSENT_VERSION` не менялась. Поля `Payment.payerName/payerPhone/payerIp/description` — миграция `20261125120000`.
- 2026-12-04: Все оплаты через CyberSource (ветка `contract-requirements`). (1) «O accesare» (`SINGLE_ACCESS`, 30 MDL) и sobre-limit (`OVERAGE`) — разовый CIT: кнопки → `/api/payments/start` → `/app/checkout`; `createCaptureContext({storeCard:false})` — без `tms.tokenCreate`, ни токена, ни подписки; одна галочка `SERVICE_CONSENT_VERSION` (`RecurringConsent.textVersion=ONE_TIME`), строка «<сумма> MDL, plată unică»; в `recordCitSuccess` ранний выход для разовых; доступ (3 гранта / оплаченный `Payment` OVERAGE) только после PAID через `fulfillPaidPayment`, идемпотентность — клейм `completionStartedAt`; RRN/approval/cardLast4 и payer-поля как у подписки, чек тот же. При выключенном CS остаётся прежний VB-путь (`vb-single-access-initiate`, `vb-overage-initiate`) как запасной до боевого запуска CS. (2) Докупка мест (`AGENCY_TOPUP`) — только CyberSource и не за переключателем; ветка VB убрана (`/api/payments/start`, страница агентства, `vb-agency-initiate` для существующего агентства → 409); агентство без подписки CS видит `TOPUP_UNAVAILABLE_MSG` (`lib/agency-topup-message.ts`), платёж не создаётся, миграции нет (`lib/agency-purchase-route.ts`). (3) `/payment-result`: текст по `purpose` (подписка/места — «abonamentul se activează», разовые и неизвестный — про активацию доступа); CS возвращает с `?pid=<Payment.id>`. Тексты про Victoriabank в `legal-content.ts` не менялись (остаётся эквайером). `SERVICE_CONSENT_VERSION` не менялась.
- 2026-12-04: billTo для CyberSource (ветка `contract-requirements`). В capture context Unified Checkout добавлен `data.orderInformation.billTo`: firstName/lastName (из `User.name`: первое слово → имя, остальное → фамилия, одно слово — в оба поля, до 60 символов), email, phoneNumber (E.164 из `User.phone`: `+373XXXXXXXX` / `0XXXXXXXX`; невалидный телефон просто опускается), country всегда `MD`. Адресных полей нет (вариант A, пока банк не потребует). Только CIT: `/api/payments/cs/capture-context` (подписка, места, докупка, «O accesare», sobre-limit) и смена карты (личная и агентская). MIT (`chargeSavedCard`, billing-cycle), void/refund/capture/reversal не менялись. `captureMandate` без изменений (форма карты не запрашивает адрес/e-mail/телефон). billTo — персональные данные: не логируется (`csRequest` пишет только op/http/status/id; закреплено тестом). Код: `lib/cybersource/bill-to.ts`. Не проверено на sandbox: принимает ли CS именно такой billTo без адреса и кириллические имена — если вернёт INVALID_DATA, адрес и транслитерацию добавлять только по решению владельца.
- 2026-12-04: Автосписания CyberSource — «оплачено, но не продлено» (ветка `contract-requirements`). Защита от двойного списания при параллельных запусках уже была атомарной: строка `Payment` с уникальным ключом `(subscriptionId, periodStart, attemptNo)` создаётся до запроса в CS (P2002 → duplicate). Закрыт другой дефект: если процесс падал между записью `PAID` и продлением, следующие запуски получали `duplicate:PAID` и подписку никогда не продлевали (клиент заплатил и терял доступ). Теперь `charge()` в шаге 0 ищет PAID MERCHANT-попытку за `periodStart = currentPeriodEnd` и продлевает (`applyPaidAttempt` → `applySuccess`, без запроса в CS); то же при `duplicate:PAID` (личная и агентская ветки). Продлевается только текущий период и только один раз (условие на `currentPeriodEnd`; повтор → `already_extended`, без второго чека). Порог «не найдено в поиске CS» перед FAILED и следующей попыткой поднят с 1 ч до 6 ч (`NOT_FOUND_GIVE_UP_MS`, рядом с `IN_FLIGHT_MS` 15 мин). Pay-now (личный): `charged_plan_changed` тоже отвечает «paid». Без миграции. Тесты: `lib/cybersource/billing-paid-recovery.test.ts`, гонка в `charge-claim.test.ts` (N параллельных вызовов → один запрос в CS).
- 2026-12-04: Бюджет времени биллинга и `maxDuration` (ветка `contract-requirements`). `export const maxDuration = 60` на `/api/cron/check-expired-plans`, `/api/cron/billing`, `/api/admin/cs-billing-run`, `/api/subscription/pay-now`, `/api/agency/subscription/pay-now` (раньше не был задан нигде; у `/api/admin/jurnal/export` свои 30 с — не менялся). Почему 60: проект на Vercel Hobby без Fluid compute — по умолчанию 10 с, максимум 60 с. Внутри `runBillingCycle` бюджет `BILLING_BUDGET_MS = 45 с` (рядом с `IN_FLIGHT_MS` / `NOT_FOUND_GIVE_UP_MS`): перед КАЖДОЙ следующей подпиской (первая всегда обрабатывается) проверяется, не вышел ли бюджет; вышел — новая не начинается, остальных подхватит следующий запуск; уже начатая подписка дорабатывает (до двух операций CS по 15 с — отсюда запас ~15 с до 60). `runBillingCycleDetailed` возвращает `{ results, stoppedByTime, remaining }` (`runBillingCycle` по-прежнему массив); cron-роуты и админ-запуск отдают `stoppedByTime`/`remaining` в ответе, остановка пишется в лог `cs_billing`. При переходе на Vercel Pro с Fluid compute значения можно поднять: `maxDuration` до 300 и `BILLING_BUDGET_MS` до ~240 000 (300 − запас на начатую подписку). Тест: `lib/cybersource/billing-budget.test.ts`.
- 2026-12-04: Гео-блоки «Verificare imobil», этап 1 (ветка `geo-layers`). Под результатом RBI (он не меняется) — раскрывающиеся блоки открытых данных, загрузка по клику: **Evaluare fiscală + Apartamente** (geodata `contestare` WMS GetFeatureInfo; HTML попапа разбирается на сервере; только объекты нашего участка: участок — точное совпадение номера, строения/помещения — префикс `<участок>.`; контакты SCT и форма оспаривания не сохраняются; список квартир — только для МКД), **Construcții pe lot** (`cadastru_data:cladiri`), **Ce se poate construi** (gislocal `s<UAT>_urban_zoning` по пересечению с полигоном участка; все зоны + оговорка исторической зоны), **PUZ/PUD** (только Кишинёв; хранятся лишь tip/zona/etapa/decizie — denumirea, beneficiar, proiectant, autori, adresa отбрасываются при разборе), **Riscuri** (сейсмика `atlase:zone` по всей стране; для Кишинёва геология, насыпной грунт, исторический центр; наводнений нет), **Sol** (soluri.gov.md `SolulAreal`). Код: `lib/geo/*`, роут `GET /api/geo/[block]?cad=` (доступ — успешная проверка этого участка этим пользователем за 30 дней; демо → «Date indisponibile în modul demo»; лимит и оплату не расходует), UI `app/app/cadastru/GeoBlocks.tsx` (номер — из успешного ответа проверки, не из редактируемого поля). Номер в слоях: без точек, сегмент участка дополнен до 4 цифр (`0100109.159` → `01001090159`). Оси EPSG:4026: CQL — `N E`, GeoJSON и BBOX WMS 1.1.1 — `E N`; `contestare` отвечает только на крупном масштабе (BBOX ±2 м, 101 px). Кэш разобранного JSON — `geo_cache` (миграция `20261204120000_add_geo_cache`; ошибки не кэшируются; очистка в cron `reset-usage`). Общий ограничитель частоты на Postgres `geo_host_state` (gislocal 1,5 с, geodata 0,5 с, soluri 1 с; бэкофф 3 мин после сброса соединения). gislocal.md отдаёт неверный промежуточный сертификат: запросы к нему идут через `node:https` с добавленным публичным DigiCert «RapidSSL TLS RSA CA G1» (`lib/geo/certs.ts`, действует до 02.11.2027); проверка TLS не отключена. Также: постоянная подсказка формата номера под полем поиска; логотип ведёт на `/app/cadastru` (в приложении) и `/` (публичные страницы).
- 2026-12-07: Ускорение гео-блоков (ветка `geo-perf` от main `7d5de3a`; поиск по адресу живёт отдельно в `geo-stage2`). (1) **Список включённых блоков** — единственное место `lib/geo/enabled-blocks.ts`: `evaluare` (+ «Apartamente»), `zonare`, `planuri`. **Решение юриста:** «Construcții pe lot», «Riscuri», «Sol» скрыты; их код, обработчики, тесты и кэш остаются (вернуть = добавить в список). Отключённый блок не показывается, не предзагружается, `/api/geo/[block]` отвечает 404 «Bloc dezactivat.» до проверок доступа, `runGeoBlock` → `not_enabled` без участка/обработчика (ни БД, ни порталов). **Принятое решение юриста:** с «Construcții pe lot» пропадает список строений участка с площадью застройки по реестру `cladiri`; для участков без налоговой оценки пользователь видит только «Nu sunt date de evaluare pentru acest teren.» и строений не видит. Внутри «Evaluare» запасной второй запрос по точке самого большого строения по-прежнему использует `getConstructii` (код, не блок интерфейса). (2) **Предзагрузка**: после успешной проверки RBI (`checkedCad && !manualMode`, не демо) `GeoBlocks.tsx` открывает один поток `GET /api/geo/prefetch?cad=` (NDJSON, `maxDuration` 25): доступ (30 дней) проверяется один раз, лимит пользователя считается за каждый блок, участок берётся ОДИН раз, блоки параллельно (`Promise.allSettled`) в порядке geodata → gislocal, строка на блок по готовности + `{done:true}`. Клиент `lib/geo/prefetch-client.ts`: открытие вкладки подхватывает идущий запрос; при обрыве потока — ровно один одиночный `/api/geo/<block>`; «недоступный» повторяется не раньше чем через 10 с; `AbortController` при смене номера/уходе/сбросе. «Apartamente» — по кнопке. Паузы лимитера не менялись. (3) **Замеры** (`lib/geo/timing.ts`, AsyncLocalStorage, без смены сигнатур): cache_read/write, slot_db, slot_wait, каждый внешний запрос (хост, мс, код, КБ), участок, other → в лог `evt:"geo"` (поле `t`) и `Server-Timing` у `/api/geo/[block]`; в потоке — в строке блока. В логе `uat` (4 цифры) вместо `sector` (7 цифр): только числа и публичные имена хостов. RBI: `runCadastruLookup` → фазы usage / connector / attempt1..N / pause / audit / release → `Server-Timing` у `/api/cadastru/lookup` и поле `t` в логе `cadastru_lookup`; VPS и MConnect без изменений на VPS не разделить (это одна «попытка»). (4) **Сброс по логотипу** на `/app/cadastru`: Topbar перехватывает обычный левый клик (средний/с модификаторами — как ссылка), событие `imoghid:cadastru-reset` (`lib/cadastru-reset.ts`) → страница меняет `key` экрана (всё состояние заново, без перезагрузки), очистка эффектов отменяет предзагрузку и запрос RBI. Сброс ничего не шлёт на сервер, лимит не возвращает; в демо снова показывается демо-карточка. (5) **TTL**: список слоёв gislocal 1 → 7 дней, колонка геометрии 7 → 30; оценка остаётся 7 дней (обновляется в течение года — «actualizate la 28.11.2026»), остальные без изменений. (6) **Минутный лимит** `userRateOk` (60 за 10 мин, в памяти инстанса) с предзагрузкой (3 на проверку) допускает ~20 проверок за 10 минут на инстанс — для обычной работы с запасом; не менялся. **Кандидаты после замеров (не делать без решения):** общий `https.Agent` с keepAlive для gislocal (сейчас корневые сертификаты разбираются на каждый запрос); `reserveSlot` одним запросом в БД вместо двух; объединение запросов gislocal в «Riscuri» (блок скрыт).
- 2026-12-07: Оценка по зданию из номера (ветка `geo-building` от main `6a8b0c6`). **Ошибка:** блок «Evaluare fiscală» делал GetFeatureInfo в точке участка и показывал здание, в которое попала точка (для `0100110.477.05.040` — здание .13 вместо .05); `buildingKey`/`unitKey` из `cadKeys` не использовались. **Исправление** (`lib/geo/evaluare.ts`): если в номере есть здание — точка этого здания из `cladiri` (`getConstructii`, кэш 30 дн.) → GetFeatureInfo в ней; ключ кэша `evaluare` = **`участок|здание`** (`evalCacheKey`, напр. `01001100477|05`), чтобы здания одного участка не затирали друг друга; номер без здания — прежний ключ (участок) и прежний путь. **Запасной путь:** здания нет в `cladiri` или в ответе оценки → прежний запрос по точке участка (+ самое большое строение), а интерфейс показывает плашку «Clădirea … nu figurează… alte construcții de pe teren, nu obiectul verificat». Адресат (`target`, введённая квартира `unit`) добавляется после кэша (`withTarget`) — одна запись на здание обслуживает любую квартиру. UI (`GeoBlocks.tsx`): карточка «Apartamentul verificat», подпись «Întreaga clădire» у здания из номера, в «Apartamente» введённая квартира первой и подсвечена. Тексты — `lib/geo/eval-scope.ts` (`EVAL_SCOPE_TEXTS`, для вычитки). Миграции нет (ключ — свободная строка); старые записи по участку истекают сами (7 дн. + очистка в cron). Проба на geodata: 3 запроса, квартира .05.040 есть в слое S1. Фикстура `contestare-decebal99d-05.json` — только публичные поля (адрес, площадь, этаж, тип, оценка), без контактов SCT и данных собственников.
- 2026-12-08: Минимум платежа 10 MDL (ветка `contract-requirements`; требование Victoriabank — меньше 10 MDL платёжные системы могут отклонить). Единая константа `MIN_AMOUNT_MDL` + `assertMinAmount`/`minAmountError` в `lib/payments.ts` («Suma minimă de plată este 10 MDL.», 400). Проверка: на единственном выходе `resolvePaymentIntent`, во всех VB-роутах инициации до `formatAmount`/Payment/согласия, в `cs/capture-context` и в `createCaptureContext` (`captureContextAmountError`: 0 < сумма < 10 → сессия не создаётся; **0.00 — только проверка карты AUTH**, не трогается); `lib/cybersource/payments.ts` и `TOPUP_MIN_MDL` используют общую константу. **Доплаты сверх лимита подняты 5 → 10 MDL** (Basic cadastru, HUB dosar; согласовано с юристом), текст в `lib/legal-content.ts` обновлён, `SERVICE_CONSENT_VERSION` не поднималась (тексты — в общей ревизии юриста). Договорная цена места (админ): ≥ 4 MDL (`agencyPriceError`, ⌈10/3⌉ — сумма ≥ 10 даже после сокращения до 3 мест); бесплатное агентство (цена 0) через админку больше не создать. Apple Pay/Google Pay не показываются: `allowedPaymentTypes: ["PANENTRY"]` (закреплено тестом).
- 2026-12-08: reCAPTCHA v2 (checkbox) на оплате CyberSource (ветка `recaptcha`; рекомендация банка против перебора карт). `lib/recaptcha.ts` → `verifyRecaptcha(token, ip, host)`: POST `google.com/recaptcha/api/siteverify` (secret, response, remoteip), таймаут 5 с, `success === true`, `hostname` ответа сверяется с хостом запроса (`x-forwarded-host`/`Host`, не с одним доменом — на Preview адреса разные). **Fail-closed:** недоступность Google/таймаут/сеть/5xx → отказ (503, «Verificarea de securitate nu este disponibilă acum…»); неверный/истёкший/повторный токен → 400 («…a eșuat. Bifați din nou căsuța.»). Проверка — в **трёх** роутах после `requireSession` и до `prisma.payment.create`/`createCaptureContext`: `/api/payments/cs/capture-context` (подписка, места, докупка, «O accesare», sobre-limit), `/api/subscription/card/capture-context` и `/api/agency/subscription/card/capture-context` (смена карты). `/api/payments/start` (только редирект), VB-роуты, `cs/complete` и крон (MIT, клиента нет) капчу не требуют. **Без ключей отключено** (оплата как раньше, Google не вызывается); ровно одна переменная из двух — отказ + ошибка конфигурации в логе (не тихий пропуск). `NEXT_PUBLIC_RECAPTCHA_SITE_KEY` вшивается при сборке. Клиент: `components/Recaptcha.tsx` (скрипт грузится по требованию только на страницах оплаты, `reset()` после любого ответа сервера — токен одноразовый), подключён в `CheckoutClient` и `CardChangeClient`. В лог — только событие и коды ошибок Google, без токена и секрета. CSP в проекте нет (если появится — `google.com/recaptcha`, `gstatic.com/recaptcha`). Тексты Politică/Termeni/cookie и `SERVICE_CONSENT_VERSION` НЕ менялись — упоминание Google reCAPTCHA в них нужно согласовать с юристом до включения ключей на проде.
- 2026-12-09: CyberSource JWT-аутентификация за флагом (ветка `cs-jwt`, коммит 1 из плана JWT/MLE; требование VictoriaBank: перейти с HTTP Signature на JWT до запуска в прод; HTTP Signature CyberSource выводит к марту 2027). `lib/cybersource/client.ts`: `CS_AUTH_MODE=signature|jwt`, по умолчанию signature — поведение не меняется. Режим jwt: RS256 (`jose`, добавлена зависимость `jose`), header `alg/kid/typ`, claims `iat`, `exp` (iat+60 с), `jti`, `iss`/`v-c-merchant-id`, `v-c-jwt-version:"2"`, `request-host`, `request-method`, `request-resource-path` (с query), для POST/PUT/PATCH `digest` + `digest-algorithm:"SHA-256"`; `Authorization: Bearer`, заголовки digest/date/signature/v-c-merchant-id не отправляются. Сверено с документацией CyberSource (JWT message) и исходником SDK cybersource-rest-client 0.0.79; не проверено на sandbox: имя claim `digest-algorithm` (в SDK — через дефис, на странице документации — `digestAlgorithm`) и принятие `kid` из CS_JWT_KID. Подпись строится только в `client.ts` (все вызовы идут через `csRequest`). MLE (шифрование запросов/ответов) НЕ включено — следующие коммиты. Тесты: `lib/cybersource/jwt-auth.test.ts`.
- 2026-12-09: CyberSource request MLE (ветка `cs-jwt`, коммит 2 из плана JWT/MLE). `lib/cybersource/client.ts`: при `CS_MLE_REQUEST=true` (только с `CS_AUTH_MODE=jwt`) тело запроса шифруется JWE (jose `CompactEncrypt`): header `alg=RSA-OAEP-256`, `enc=A256GCM`, `cty=JWT`, `kid` = serialNumber из subject сертификата CyberSource (не X.509 serial), `iat`; тело запроса — `{"encryptedRequest":"<jwe>"}`, Content-Type прежний. Шифрование — до подписи: digest в JWT считается по телу, уходящему в сеть. Шифруются только POST `/pts/v2/payments` и `/pts/v2/payments/{id}/(voids|refunds|captures|reversals)` (в SDK cybersource-rest-client 0.0.79 это операции с optional-MLE); поиск (`/tss/v2/searches`), детали транзакции, TMS GET/DELETE и capture context (`/uc/v1/sessions`, в SDK MLE=false) не шифруются. Срок действия сертификата проверяется на каждом запросе. Response MLE (расшифровка ответов) — следующий коммит. Тесты: `lib/cybersource/mle-request.test.ts` (сертификат и ключ генерируются в тесте через openssl, без openssl тесты пропускаются).
- 2026-12-09: CyberSource response MLE (ветка `cs-jwt`, коммит 3 из плана JWT/MLE). `lib/cybersource/client.ts`: при `CS_MLE_RESPONSE=true` (только с `CS_AUTH_MODE=jwt`) к тем же запросам, что шифруются request MLE (POST `/pts/v2/payments` и `/pts/v2/payments/{id}/(voids|refunds|captures|reversals)`), в JWT добавляется claim `v-c-response-mle-kid` = `CS_MLE_RESPONSE_KID` (по SDK cybersource-rest-client 0.0.79 и документации JWT это claim токена, а НЕ HTTP-заголовок). Ответ `{"encryptedResponse":"<JWE>"}` расшифровывается приватным ключом (jose `compactDecrypt`, `crypto.createPrivateKey`; алгоритм RSA-OAEP или RSA-OAEP-256 берётся из заголовка JWE) и дальше идёт как обычный JSON (в т.ч. зашифрованные ошибки 4xx). Открытый ответ (401 по JWT, ошибка шлюза, не-JSON) обрабатывается как раньше. Не удалась расшифровка → `CsTransportError("decrypt")`: исход операции у CS неизвестен → платёж UNKNOWN и сверка поиском (TSS не шифруется). Capture context, TSS и TMS не затронуты. Не проверено на sandbox: нужен ли claim `v-c-response-mle-algo` (SDK его не шлёт; по документации с 01.03.2027 ответы по умолчанию RSA-OAEP-256), и какие эндпоинты CS отвечает зашифрованно. Тесты: `lib/cybersource/mle-response.test.ts`.
- 2026-12-11: «Verificare imobil» — состояние переживает переход между разделами (ветка `fix-cadastru-state`, баг; «Verificări recente» — отдельной задачей). **Причина:** состояние жило в `useState` страницы, при уходе она размонтировалась, а `useEffect`-очистка делала `abort()` у fetch — сервер доводил платный запрос до конца, а результат пропадал. **Теперь:** `lib/cadastru-session.ts` (`CadastruSessionStore`) + `app/app/cadastru/CadastruSessionProvider.tsx` в `app/app/layout.tsx`; запрос идёт из хранилища без AbortSignal, результат ждёт в памяти. Полный ответ реестра (адрес, титуляры) — ТОЛЬКО в памяти; в `sessionStorage` (ключ `imoghid:cadastru:v1:<userId>`, TTL 24 ч) лежат лишь введённый номер, `checkedCad`, открытые блоки гео и метка времени. После перезагрузки восстанавливаются номер и блоки, а экран без результата (результат вернёт история в «Verificări recente»). Без userId (демо) ничего не пишется; демо-поведение не менялось. Клик по логотипу и по «Verificare imobil» больше ничего не сбрасывает (`lib/cadastru-reset.ts` и тест удалены, перехват в `Topbar` убран); очистка — только кнопка «Căutare nouă» (`store.clear()` + новый key экрана, на сервер ничего не шлёт). Выход из аккаунта — через `lib/app-sign-out.ts` (`appSignOut` очищает память и sessionStorage перед `signOut`); все прежние `signOut(...)` заменены. Предложение по «Verificări recente» (таблица, 24 ч бесплатно, 90 дней) — в плане, не реализовано. Тесты: `lib/cadastru-session.test.ts`.
