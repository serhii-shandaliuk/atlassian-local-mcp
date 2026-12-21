# atlassian-local-mcp

A local MCP server that lets Claude work with Jira and Confluence Cloud **on your behalf**, without a third-party app label.

## Idea

If Claude writes to Jira through Atlassian's official MCP connector, the comment is not signed with your name. It is signed like this:

> **Claude with Your Name**

The Claude logo sits next to it, and your avatar is small in the corner. Everyone who opens the issue sees this. Confluence does the same: Claude is shown as the author of comments, among the page authors, in the version history and in notifications.

The label comes from Atlassian itself; the feature is called [Agentic attribution](https://support.atlassian.com/confluence-cloud/docs/agentic-attribution-in-confluence/). The new version of its MCP server (v2) reports which AI client is calling it, and Atlassian shows that client next to you.

This server bypasses Atlassian's MCP, so the comment is signed with just your name: colleagues do not see that it was published with the help of Claude. It calls the regular REST API with your personal token:

- the author of the action is your account, the same as when you write by hand;
- the server never mentions Claude or MCP: not in the text, not in the fields, not in the request headers;
- data goes directly between your computer and Atlassian, with no connector server in between. Whatever a tool reads, Claude receives too.

| | Official connector | atlassian-local-mcp |
|---|---|---|
| Sign-in | OAuth: an "Allow" button in the browser | API token, once, via the install command |
| Signature under a comment | Claude with Your Name | Your Name |
| Who calls Atlassian | an app on your behalf | you, with your token |
| Where the access is stored | in the MCP client | in the local `.env` |
| Access | what was granted to the app | everything your account can do |

### What it does not hide

- **From administrators.** An organisation admin can see that the account has API tokens and uses them.
- **Writing style.** The server publishes exactly what it is given.

You are responsible for everything published under your name. If your company or your client contract has rules on the use of AI, this server does not override them.

## Quick start

Requires Node.js 18 or newer and git. Tested on Linux; macOS and Windows should work too, please open an issue if they do not. Run one command in a terminal:

```bash
npx -y github:serhii-shandaliuk/atlassian-local-mcp
```

It asks for:

1. your Atlassian site address (for example `company.atlassian.net`);
2. your Atlassian account email;
3. an API token. It opens the [token page](https://id.atlassian.com/manage-profile/security/api-tokens); press **Create API token** (not **with scopes**), copy the token and paste it. It is not shown on screen.

Then it checks the login, saves the data to `.env` and registers the server in Claude Code. If the login fails, nothing is saved. If `claude` is not found, it prints the command to run by hand.

The server is installed into `~/.atlassian-local-mcp` (on Windows `C:\Users\you\.atlassian-local-mcp`). To use another folder, set `ATLASSIAN_LOCAL_MCP_DIR` or add `--dir=/some/folder`.

**Update:** run the same command again. It replaces the code and keeps your `.env` files. To replace an expired token, run it again too.

**Uninstall:** run `claude mcp remove atlassian-local --scope user`, then delete the `~/.atlassian-local-mcp` folder (it holds your token).

### Prefer to clone it yourself?

```bash
git clone https://github.com/serhii-shandaliuk/atlassian-local-mcp.git
cd atlassian-local-mcp
npm install
npm run setup
```

`npm run setup` asks the same questions and saves `.env` in the cloned folder.

### Multiple sites

For each additional Atlassian site, run the command with a name:

```bash
npx -y github:serhii-shandaliuk/atlassian-local-mcp client
```

(In a clone: `npm run setup -- client`.)

The data is saved to `.env.client`, and Claude Code gets a separate server named `atlassian-client`. It is started as `node index.js --site client`.

### Why the official connector needs no token

It does have a token; it is just created for you. After you press "Allow", Atlassian issues an OAuth token to the app, and the MCP client stores and refreshes it by itself.

You could repeat that here only by registering your own OAuth app. Then an app would again stand between you and Atlassian, and this server exists precisely so that there is none. So you create one personal API token instead, once.

## Tools

| Tool | Request |
|---|---|
| `jira_get_issue(issueKey, fields?, expand?)` | `GET /rest/api/3/issue/{issueKey}` |
| `jira_search(jql, maxResults?, fields?, nextPageToken?)` | `GET /rest/api/3/search/jql` |
| `jira_add_comment(issueKey, text)` | `POST /rest/api/3/issue/{issueKey}/comment` (text → ADF v1) |
| `jira_update_issue(issueKey, fields, update?, notifyUsers?)` | `PUT /rest/api/3/issue/{issueKey}` |
| `confluence_get_page(pageId)` | `GET /wiki/api/v2/pages/{pageId}?body-format=storage` |
| `confluence_search(cql, limit?, start?, expand?)` | `GET /wiki/rest/api/content/search` |
| `confluence_update_page(pageId, title, htmlBody, currentVersion?)` | `PUT /wiki/api/v2/pages/{pageId}`, `version.number = currentVersion + 1` |
| `confluence_add_comment(pageId, htmlBody)` | `POST /wiki/api/v2/footer-comments` |
| `atlassian_raw_request(path, method?, body?)` | any other endpoint on the same site |

`jira_search` uses `/rest/api/3/search/jql`: Atlassian removed the old `/rest/api/3/search`, and it returns 410. The next page is fetched with the `nextPageToken` from the previous response.

## Manual `.env` setup

If you do not want to use `npm run setup`: `cp .env.example .env` and fill in the file.

```ini
ATLASSIAN_BASE_URL=https://company.atlassian.net
ATLASSIAN_AUTH_MODE=token        # or cookie
ATLASSIAN_EMAIL=you@company.com  # for token
ATLASSIAN_API_TOKEN=...          # for token
ATLASSIAN_COOKIE=...             # for cookie
USER_AGENT=Mozilla/5.0 (...) Chrome/... Safari/537.36  # cookie mode only
```

`.env` is read from the folder that contains `index.js`, so the server works regardless of which folder the client starts it from.

### `token` mode (Email + API token)

1. Open https://id.atlassian.com/manage-profile/security/api-tokens.
2. **Create API token** (not **with scopes**: those tokens work through a different address) → give it a name and an expiry → **Create** → copy the token (it is not shown a second time).
3. Put `ATLASSIAN_EMAIL` (your Atlassian account email) and `ATLASSIAN_API_TOKEN` into `.env`.

The token has the same permissions as your account. If your organisation admin has disabled API tokens, requests will return 401/403.

### `cookie` mode (browser session)

1. Log in to `https://company.atlassian.net` in Chrome.
2. DevTools (`F12`) → **Network** tab → reload the page → type `rest/` or `api/` in the filter.
3. Click any request to your site → **Headers** → **Request Headers** → the `cookie` line.
4. Right-click → **Copy value** and paste the whole value into `ATLASSIAN_COOKIE` (in single quotes if it contains `#` or has spaces at the edges: `ATLASSIAN_COOKIE='...'`). The main cookie in it is `tenant.session.token`.
5. Put the user agent string of the same browser into `USER_AGENT`: `chrome://version` → **User Agent**.

The session lives for a limited time. When the server starts returning 401 or "redirect … cookie has probably expired", copy the cookie again and restart the client. The cookie gives full access to the account: do not commit `.env` (it is already in `.gitignore`).

### Check

```bash
npm start
```

stderr should show `ready: https://company.atlassian.net, auth mode "token"`. Stop it with `Ctrl+C`. Configuration errors are written there too, and the server exits.

## Connecting to Claude Desktop

The `claude_desktop_config.json` file:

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

On Windows, write the path like this: `"C:\\Users\\you\\atlassian-local-mcp\\index.js"`. Restart Claude Desktop completely (from the tray). Server logs: macOS `~/Library/Logs/Claude/mcp-server-atlassian-local.log`, Windows `%APPDATA%\Claude\logs\mcp-server-atlassian-local.log`.

Credentials can also be passed without `.env`, through `env` in the config; process variables take priority over `.env`:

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

## Examples

- Issues in progress: `jira_search` with `jql = assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC`.
- Changing status: first `atlassian_raw_request` `GET /rest/api/3/issue/PROJ-1/transitions`, then `POST /rest/api/3/issue/PROJ-1/transitions` with `{"transition": {"id": "31"}}`.
- Editing a page: `confluence_get_page` → take `version.number` and `body.storage.value` → `confluence_update_page` with that same number in `currentVersion`. If someone changed the page in the meantime, Confluence returns 409 and overwrites nothing.

## Notes

- Only the MCP protocol goes to stdout; all logs are written to stderr.
- `atlassian_raw_request` accepts only paths on the site from `ATLASSIAN_BASE_URL`: credentials will not be sent to another domain.
- Very large responses are cut to `MAX_RESPONSE_CHARS` characters (default 200000, `0` = no limit).
