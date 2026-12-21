#!/usr/bin/env node
// One-command setup: asks for the site, email and API token, checks them against Atlassian,
// saves them to .env and registers the server in Claude Code.
// "npm run setup -- NAME" sets up one more site: .env.NAME, registered as atlassian-NAME.
// Nothing is saved unless the login works. The token is never printed.

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const siteName = process.argv.slice(2).find((a) => !a.startsWith("--")) || "";
const envName = siteName ? `.env.${siteName}` : ".env";
const envFile = path.join(dir, envName);
const serverFile = path.join(dir, "index.js");
const TOKEN_PAGE = "https://id.atlassian.com/manage-profile/security/api-tokens";
const SERVER_NAME = siteName ? `atlassian-${siteName}` : "atlassian-local";
const SERVER_ARGS = siteName ? [serverFile, "--site", siteName] : [serverFile];

function fail(message) {
  console.error(`\n✖ ${message}`);
  process.exit(1);
}

function ask(question, { hidden = false, fallback = "" } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl.on("SIGINT", () => fail("Скасовано, нічого не збережено."));
    rl.question(fallback ? `${question} [${fallback}]: ` : `${question}: `, (answer) => {
      rl.close();
      if (hidden) process.stdout.write("\n");
      resolve(answer.trim() || fallback);
    });
    // The question is already on screen; from here on, do not echo what is typed or pasted.
    if (hidden) rl._writeToOutput = () => {};
  });
}

function openBrowser(url) {
  const [cmd, args] =
    process.platform === "darwin" ? ["open", [url]]
    : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]]
    : ["xdg-open", [url]];
  const child = spawn(cmd, args, { stdio: "ignore", detached: true });
  child.on("error", () => {}); // The link is printed anyway.
  child.unref();
}

function normalizeSite(input) {
  let value = input.trim();
  if (!value) fail("Адреса сайту порожня.");
  if (!/^https?:\/\//i.test(value)) value = `https://${value.includes(".") ? value : `${value}.atlassian.net`}`;
  let url;
  try {
    url = new URL(value);
  } catch {
    fail(`Неправильна адреса: ${input}`);
  }
  if (url.protocol !== "https:") fail("Адреса має починатися з https://");
  return url.origin;
}

function readEnv(text, key) {
  return text.match(new RegExp(`^${key}=(.*)$`, "m"))?.[1].trim() ?? "";
}

function writeEnv(text, key, value) {
  const line = `${key}=${value}`;
  const re = new RegExp(`^${key}=.*$`, "m");
  return re.test(text) ? text.replace(re, () => line) : `${text.replace(/\n*$/, "\n")}${line}\n`;
}

async function checkLogin(site, email, token) {
  let res;
  try {
    res = await fetch(`${site}/rest/api/3/myself`, {
      headers: {
        Authorization: `Basic ${Buffer.from(`${email}:${token}`).toString("base64")}`,
        Accept: "application/json",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(20000),
    });
  } catch (err) {
    fail(`Не вдалося з'єднатися з ${site}: ${err.cause?.message || err.message}`);
  }
  if (res.status === 401) fail("Atlassian не прийняв email або токен (401). Нічого не збережено.");
  if (!res.ok) fail(`Atlassian відповів HTTP ${res.status}. Нічого не збережено.`);
  return res.json();
}

function registerInClaudeCode() {
  const args = ["mcp", "add", SERVER_NAME, "--scope", "user", "--", "node", ...SERVER_ARGS];
  const manual = `claude mcp add ${SERVER_NAME} --scope user -- node "${serverFile}"${siteName ? ` --site ${siteName}` : ""}`;
  const existing = spawnSync("claude", ["mcp", "get", SERVER_NAME], { encoding: "utf8" });
  if (existing.error) {
    console.log(`• Claude Code не знайдено. Щоб підключити сервер вручну:\n  ${manual}`);
  } else if (existing.status === 0 && existing.stdout.includes(serverFile)) {
    console.log(`✔ У Claude Code вже зареєстрований як ${SERVER_NAME}.`);
  } else if (existing.status === 0) {
    console.log(`• У Claude Code вже є ${SERVER_NAME} з іншої папки, я його не змінював.`);
  } else if (spawnSync("claude", args, { encoding: "utf8" }).status === 0) {
    console.log(`✔ Зареєстровано в Claude Code як ${SERVER_NAME}.`);
  } else {
    console.log(`• Не вдалося зареєструвати автоматично. Виконайте:\n  ${manual}`);
  }
}

if (siteName && !/^[a-z0-9][a-z0-9-]*$/i.test(siteName)) fail("Назва сайту: лише латинські літери, цифри й дефіс.");
if (!process.stdin.isTTY) fail("Запустіть у звичайному терміналі: npm run setup");

const source = fs.existsSync(envFile) ? envFile : path.join(dir, ".env.example");
let env = fs.readFileSync(source, "utf8");
const saved = source === envFile;

const site = normalizeSite(
  await ask("Сайт Atlassian (напр. company.atlassian.net)", { fallback: saved ? readEnv(env, "ATLASSIAN_BASE_URL") : "" })
);
const email = await ask("Email акаунта Atlassian", { fallback: saved ? readEnv(env, "ATLASSIAN_EMAIL") : "" });
if (!email) fail("Email порожній.");

console.log(`\nСтворіть токен кнопкою "Create API token" (не "with scopes") і скопіюйте його:\n${TOKEN_PAGE}\n`);
if (!process.argv.includes("--no-open")) openBrowser(TOKEN_PAGE);

const token = (await ask("Вставте токен (на екрані його не буде видно)", { hidden: true })).replace(/\s+/g, "");
if (!token) fail("Токен порожній, нічого не збережено.");

const me = await checkLogin(site, email, token);

env = writeEnv(env, "ATLASSIAN_BASE_URL", site);
env = writeEnv(env, "ATLASSIAN_AUTH_MODE", "token");
env = writeEnv(env, "ATLASSIAN_EMAIL", email);
env = writeEnv(env, "ATLASSIAN_API_TOKEN", token);
fs.writeFileSync(envFile, env, { mode: 0o600 });
fs.chmodSync(envFile, 0o600);

console.log(`✔ Вхід працює: ${me.displayName}. Дані збережено в ${envName}.`);
registerInClaudeCode();
console.log("\nГотово. Перезапустіть Claude Code, щоб з'явилися інструменти.");
