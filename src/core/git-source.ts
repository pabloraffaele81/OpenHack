import { spawn } from "node:child_process";
import { mkdir, rm, stat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";

/**
 * Hosted installs (e.g. on Railway) have no local checkout to scan, so a scan path may also be
 * an https Git URL. It is cloned (shallow) under <home>/repos/<host>/<owner>/<repo> and refreshed
 * on every later scan. A GITHUB_TOKEN, when set, authenticates github.com without being written
 * to disk or command lines.
 */
export function isGitUrl(value: string): boolean {
  return /^https:\/\/[^\s]+$/i.test(value.trim());
}

export function reposRoot(home: string): string { return join(home, "repos"); }

export function gitCheckoutPath(home: string, value: string): string {
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new Error("Invalid Git repository URL."); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("Invalid Git repository URL: use https://host/owner/repo without credentials.");
  }
  const segments = url.pathname.replace(/\.git$/i, "").split("/").filter(Boolean);
  const safe = /^[A-Za-z0-9._-]+$/;
  if (segments.length < 2 || !segments.every(part => safe.test(part) && part !== "." && part !== "..") || !safe.test(url.hostname)) {
    throw new Error("Invalid Git repository URL: use https://host/owner/repo.");
  }
  return join(reposRoot(home), url.hostname.toLowerCase(), ...segments);
}

function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  const token = process.env.GITHUB_TOKEN?.trim();
  if (token) {
    const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
    env.GIT_CONFIG_COUNT = "1";
    env.GIT_CONFIG_KEY_0 = "http.https://github.com/.extraheader";
    env.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${basic}`;
  }
  return env;
}

function git(args: string[], cwd?: string): Promise<void> {
  return new Promise((done, fail) => {
    const child = spawn("git", args, { cwd, env: gitEnv(), stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", chunk => { if (stderr.length < 4000) stderr += String(chunk); });
    const timer = setTimeout(() => child.kill("SIGKILL"), 10 * 60_000);
    child.once("error", error => {
      clearTimeout(timer);
      fail(new Error((error as NodeJS.ErrnoException).code === "ENOENT" ? "OpenHack cannot clone repositories: git is not installed." : error.message));
    });
    child.once("close", code => {
      clearTimeout(timer);
      if (code === 0) return done();
      const reason = stderr.split("\n").map(line => line.trim()).filter(Boolean).pop() ?? `git exited with ${code}`;
      if (/could not read Username|Authentication failed|not found/i.test(reason)) {
        return fail(new Error(`OpenHack cannot clone this repository: it doesn't exist, or it is private and ${process.env.GITHUB_TOKEN ? "GITHUB_TOKEN has no access to it" : "GITHUB_TOKEN is not set"}.`));
      }
      fail(new Error(`OpenHack cannot clone this repository: ${reason}`));
    });
  });
}

async function isCheckout(path: string): Promise<boolean> {
  return stat(join(path, ".git")).then(info => info.isDirectory(), () => false);
}

/** Pulls the latest default branch into an existing clone. */
async function refresh(path: string): Promise<void> {
  await git(["fetch", "--depth", "1", "origin", "HEAD"], path);
  await git(["reset", "--hard", "FETCH_HEAD"], path);
  await git(["clean", "-fdx"], path);
}

/** Resolves a scan path: a Git URL becomes a fresh local clone; an earlier clone is refreshed; anything else is returned unchanged. */
export async function prepareScanPath(home: string, value: string): Promise<string> {
  if (isGitUrl(value)) {
    const target = gitCheckoutPath(home, value);
    if (await isCheckout(target)) { await refresh(target); return target; }
    await rm(target, { recursive: true, force: true });
    await mkdir(resolve(target, ".."), { recursive: true, mode: 0o700 });
    const url = new URL(value.trim());
    url.pathname = url.pathname.replace(/\/+$/, "");
    try { await git(["clone", "--depth", "1", "--", url.toString(), target]); }
    catch (error) { await rm(target, { recursive: true, force: true }); throw error; }
    return target;
  }
  const root = resolve(reposRoot(home));
  const path = resolve(value.trim());
  const inside = relative(root, path);
  if (inside && !inside.startsWith("..") && !inside.startsWith(sep) && await isCheckout(path)) await refresh(path);
  return value;
}
