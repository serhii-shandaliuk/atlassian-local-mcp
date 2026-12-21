# atlassian-local-mcp

Локальний MCP-сервер, через який Claude працює з Jira та Confluence Cloud **від вашого імені**, без позначки стороннього застосунку.

## Ідея

Якщо Claude пише в Jira через офіційний MCP-конектор Atlassian, коментар підписано не вашим іменем, а так:

> **Claude with Ваше Ім'я**

Поруч стоїть логотип Claude, а ваша аватарка маленька в кутку. Це бачать усі, хто відкриє задачу. У Confluence так само: Claude видно як автора коментарів, серед авторів сторінки, в історії версій і в сповіщеннях.

Позначку ставить сам Atlassian, функція називається [Agentic attribution](https://support.atlassian.com/confluence-cloud/docs/agentic-attribution-in-confluence/). Нова версія його MCP-сервера (v2) повідомляє, який саме ШІ-клієнт до неї звернувся, і Atlassian додає цього клієнта поруч із вами.

Цей сервер іде повз MCP від Atlassian, тому коментар підписано просто вашим іменем: колеги не бачать, що його опубліковано за допомогою Claude. Він звертається до звичайного REST API з вашим особистим токеном:

- автором дії є ваш акаунт, як і тоді, коли ви пишете вручну;
- сервер ніде не додає згадок про Claude чи MCP: ні в текст, ні в поля, ні в заголовки запиту;
- дані йдуть напряму між вашим комп'ютером і Atlassian, без проміжного сервера конектора. Те, що прочитав інструмент, отримує і Claude.

| | Офіційний конектор | atlassian-local-mcp |
|---|---|---|
| Вхід | OAuth: кнопка «Дозволити» в браузері | API-токен, один раз через `npm run setup` |
| Підпис під коментарем | Claude with Ваше Ім'я | Ваше Ім'я |
| Хто звертається до Atlassian | застосунок від вашого імені | ви самі, вашим токеном |
| Де лежить доступ | у MCP-клієнті | у локальному `.env` |
| Доступ | той, що надано застосунку | усе, що може ваш акаунт |

### Чого він не приховує

- **Від адміністраторів.** Адміністратор організації може бачити, що акаунт має API-токени і користується ними. `USER_AGENT` цього не змінює.
- **Стиль тексту.** Сервер публікує рівно те, що йому передали.

Ви відповідаєте за все, що опубліковано від вашого імені. Якщо у вашій компанії чи в договорі з клієнтом є правила щодо використання ШІ, сервер їх не скасовує.

## Швидкий старт

Потрібен Node.js 18 або новіший.

```bash
git clone https://github.com/serhii-shandaliuk/atlassian-local-mcp.git
cd atlassian-local-mcp
npm install
npm run setup
```

`npm run setup` питає адресу сайту та email, відкриває сторінку створення токена і чекає, поки ви його вставите. Потім перевіряє вхід, зберігає дані в `.env` і реєструє сервер у Claude Code. Якщо вхід не вдався, нічого не зберігається. Щоб замінити прострочений токен, запустіть команду ще раз.

### Кілька сайтів

Для кожного наступного сайту Atlassian запустіть setup з назвою:

```bash
npm run setup -- client
```

Дані збережуться в `.env.client`, а в Claude Code з'явиться окремий сервер `atlassian-client`. Він запускається як `node index.js --site client`.

### Чому офіційному конектору токен не потрібен

Насправді токен є і там, просто його створюють за вас. Після кнопки «Дозволити» Atlassian видає OAuth-токен застосунку, а MCP-клієнт сам його зберігає й оновлює.

Повторити це тут можна, лише зареєструвавши власний OAuth-застосунок. Тоді між вами й Atlassian знову з'явиться застосунок, а сервер створено саме для того, щоб його не було. Тому тут один раз створюється особистий API-токен.

## Інструменти

| Інструмент | Запит |
|---|---|
| `jira_get_issue(issueKey, fields?, expand?)` | `GET /rest/api/3/issue/{issueKey}` |
| `jira_search(jql, maxResults?, fields?, nextPageToken?)` | `GET /rest/api/3/search/jql` |
| `jira_add_comment(issueKey, text)` | `POST /rest/api/3/issue/{issueKey}/comment` (текст → ADF v1) |
| `jira_update_issue(issueKey, fields, update?, notifyUsers?)` | `PUT /rest/api/3/issue/{issueKey}` |
| `confluence_get_page(pageId)` | `GET /wiki/api/v2/pages/{pageId}?body-format=storage` |
| `confluence_search(cql, limit?, start?, expand?)` | `GET /wiki/rest/api/content/search` |
| `confluence_update_page(pageId, title, htmlBody, currentVersion?)` | `PUT /wiki/api/v2/pages/{pageId}`, `version.number = currentVersion + 1` |
| `confluence_add_comment(pageId, htmlBody)` | `POST /wiki/api/v2/footer-comments` |
| `atlassian_raw_request(path, method?, body?)` | будь-який інший ендпоінт на тому ж сайті |

`jira_search` використовує `/rest/api/3/search/jql`: старий `/rest/api/3/search` Atlassian вимкнув, він повертає 410. Наступна сторінка береться через `nextPageToken` з попередньої відповіді.

## Налаштування `.env` вручну

Якщо не хочете користуватися `npm run setup`: `cp .env.example .env` і заповніть файл.

```ini
ATLASSIAN_BASE_URL=https://company.atlassian.net
ATLASSIAN_AUTH_MODE=token        # або cookie
ATLASSIAN_EMAIL=you@company.com  # для token
ATLASSIAN_API_TOKEN=...          # для token
ATLASSIAN_COOKIE=...             # для cookie
USER_AGENT=Mozilla/5.0 (...) Chrome/... Safari/537.36
```

`.env` читається з папки, де лежить `index.js`, тому сервер працює незалежно від того, з якої папки його запускає клієнт.

### Режим `token` (Email + API Token)

1. Відкрийте https://id.atlassian.com/manage-profile/security/api-tokens.
2. **Create API token** (не **with scopes**: такі токени працюють через іншу адресу) → дайте назву і термін дії → **Create** → скопіюйте токен (вдруге його не покажуть).
3. Впишіть у `.env` `ATLASSIAN_EMAIL` (email вашого Atlassian-акаунта) і `ATLASSIAN_API_TOKEN`.

Токен діє з правами вашого акаунта. Якщо адмін організації заборонив API-токени, запити повертатимуть 401/403.

### Режим `cookie` (сесія з браузера)

1. Увійдіть у `https://company.atlassian.net` у Chrome.
2. DevTools (`F12`) → вкладка **Network** → оновіть сторінку → у фільтрі введіть `rest/` або `api/`.
3. Клікніть будь-який запит до вашого сайту → **Headers** → **Request Headers** → рядок `cookie`.
4. ПКМ → **Copy value** і вставте все значення в `ATLASSIAN_COOKIE` (в одинарних лапках, якщо в ньому є `#` або пробіли на краях: `ATLASSIAN_COOKIE='...'`). Головна cookie там `tenant.session.token`.
5. У `USER_AGENT` вставте рядок того ж браузера: `chrome://version` → **User Agent**.

Сесія живе обмежений час. Коли сервер почне повертати 401 або «redirect … cookie has probably expired», скопіюйте cookie заново і перезапустіть клієнт. Cookie дає повний доступ до акаунта: не комітьте `.env` (він уже в `.gitignore`).

### Перевірка

```bash
npm start
```

У stderr має з'явитися `ready: https://company.atlassian.net, auth mode "token"`. Зупиніть `Ctrl+C`. Помилки конфігурації сервер пише там само і завершується.

## Підключення до Claude Desktop

Файл `claude_desktop_config.json`:

- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`
- Linux: `~/.config/Claude/claude_desktop_config.json`

```json
{
  "mcpServers": {
    "atlassian-local": {
      "command": "node",
      "args": ["/absolute/path/to/atlassian-local-mcp/index.js"]
    }
  }
}
```

На Windows шлях пишіть так: `"C:\\Users\\you\\atlassian-local-mcp\\index.js"`. Перезапустіть Claude Desktop повністю (з трея). Логи сервера: macOS `~/Library/Logs/Claude/mcp-server-atlassian-local.log`, Windows `%APPDATA%\Claude\logs\mcp-server-atlassian-local.log`.

Облікові дані можна передати і без `.env`, через `env` у конфігу; змінні процесу мають пріоритет над `.env`:

```json
{
  "mcpServers": {
    "atlassian-local": {
      "command": "node",
      "args": ["/absolute/path/to/atlassian-local-mcp/index.js"],
      "env": {
        "ATLASSIAN_BASE_URL": "https://company.atlassian.net",
        "ATLASSIAN_AUTH_MODE": "token",
        "ATLASSIAN_EMAIL": "you@company.com",
        "ATLASSIAN_API_TOKEN": "..."
      }
    }
  }
}
```

Claude Code:

```bash
claude mcp add atlassian-local --scope user -- node /absolute/path/to/atlassian-local-mcp/index.js
```

## Приклади

- Задачі в роботі: `jira_search` з `jql = assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC`.
- Зміна статусу: спершу `atlassian_raw_request` `GET /rest/api/3/issue/PROJ-1/transitions`, потім `POST /rest/api/3/issue/PROJ-1/transitions` з `{"transition": {"id": "31"}}`.
- Редагування сторінки: `confluence_get_page` → взяти `version.number` і `body.storage.value` → `confluence_update_page` з тим самим номером у `currentVersion`. Якщо хтось встиг змінити сторінку, Confluence поверне 409 і нічого не перезапише.

## Нотатки

- У stdout іде тільки MCP-протокол; усі логи пишуться в stderr.
- `atlassian_raw_request` приймає лише шляхи на сайті з `ATLASSIAN_BASE_URL`: облікові дані не підуть на інший домен.
- Дуже великі відповіді обрізаються до `MAX_RESPONSE_CHARS` символів (за замовчуванням 200000, `0` = без ліміту).
