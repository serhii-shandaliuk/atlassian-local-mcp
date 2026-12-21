#!/usr/bin/env node
// One-command installer: npx -y github:serhii-shandaliuk/atlassian-local-mcp [site-name]
// Copies the server into a permanent folder (default ~/.atlassian-local-mcp, or ATLASSIAN_LOCAL_MCP_DIR,
// or --dir=PATH), installs production dependencies there and runs setup.js from that folder.
// Running it again updates the code and keeps the existing .env* files.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const source = path.dirname(fileURLToPath(import.meta.url));
const FILES = ["index.js", "setup.js", "install.js", "package.json", "package-lock.json", ".env.example", "README.md"];

function fail(message) {
  console.error(`\n✖ ${message}`);
  process.exit(1);
}

const argv = process.argv.slice(2);
const dirArg = argv.find((a) => a.startsWith("--dir="))?.slice(6);
const setupArgs = argv.filter((a) => !a.startsWith("--dir="));
const target = path.resolve(dirArg || process.env.ATLASSIAN_LOCAL_MCP_DIR || path.join(os.homedir(), ".atlassian-local-mcp"));

if (Number(process.versions.node.split(".")[0]) < 18) fail("Node.js 18 or newer is required.");
if (!process.stdin.isTTY) fail("Run this in a regular terminal.");

console.log(`Installing into ${target}`);
fs.mkdirSync(target, { recursive: true });

if (fs.realpathSync(target) !== fs.realpathSync(source)) {
  for (const file of FILES) {
    const from = path.join(source, file);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(target, file)); // .env* files are never touched
  }
}

const npm = spawnSync("npm", ["install", "--omit=dev", "--no-audit", "--no-fund", "--loglevel=error"], {
  cwd: target,
  stdio: "inherit",
  shell: process.platform === "win32", // npm is npm.cmd on Windows
});
if (npm.error || npm.status !== 0) fail("npm install failed in the target folder.");

const setup = spawnSync(process.execPath, [path.join(target, "setup.js"), ...setupArgs], { cwd: target, stdio: "inherit" });
process.exit(setup.status ?? 1);
