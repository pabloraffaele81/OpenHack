import { describe, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { gitCheckoutPath, isGitUrl, prepareScanPath } from "../src/core/git-source";

describe("git scan sources", () => {
  test("recognises https URLs only", () => {
    expect(isGitUrl("https://github.com/a/b")).toBe(true);
    expect(isGitUrl("/home/me/project")).toBe(false);
    expect(isGitUrl("git@github.com:a/b.git")).toBe(false);
  });
  test("maps URLs to a checkout under home/repos and rejects unsafe ones", () => {
    expect(gitCheckoutPath("/h", "https://github.com/a/b.git")).toBe("/h/repos/github.com/a/b");
    expect(() => gitCheckoutPath("/h", "https://user:pw@github.com/a/b")).toThrow();
    expect(() => gitCheckoutPath("/h", "https://github.com/a/..")).toThrow();
    expect(() => gitCheckoutPath("/h", "https://github.com/a")).toThrow();
  });
  test("leaves ordinary folders untouched", async () => {
    const home = await mkdtemp(join(tmpdir(), "oh-git-"));
    expect(await prepareScanPath(home, "/some/folder")).toBe("/some/folder");
  });
  test("refreshes an existing clone under home/repos", async () => {
    const home = await mkdtemp(join(tmpdir(), "oh-git-"));
    const origin = join(home, "origin");
    const run = (args: string[], cwd: string) => expect(spawnSync("git", args, { cwd }).status).toBe(0);
    spawnSync("mkdir", ["-p", origin]);
    run(["init", "-q", "-b", "main"], origin);
    await writeFile(join(origin, "a.txt"), "1");
    run(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "1", "--allow-empty"], origin);
    run(["add", "."], origin);
    run(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "2"], origin);
    const clone = join(home, "repos", "example.com", "o", "r");
    spawnSync("mkdir", ["-p", join(home, "repos", "example.com", "o")]);
    run(["clone", "-q", "--depth", "1", `file://${origin}`, clone], home);
    await writeFile(join(origin, "b.txt"), "2");
    run(["add", "."], origin);
    run(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "3"], origin);
    expect(await prepareScanPath(home, clone)).toBe(clone);
    expect(await Bun.file(join(clone, "b.txt")).text()).toBe("2");
  });
});
