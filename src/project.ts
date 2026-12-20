// Read-only access to a project's files. Nothing in here, or anywhere outside
// src/store/, opens a file for writing (test/readonly.test.ts checks).

import { existsSync, globSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";

/** Folders a glob never walks into: dependencies, git, and session worktrees. */
function skipped(path: string): boolean {
  const p = toPosix(path);
  if (p === ".claude/worktrees" || p.startsWith(".claude/worktrees/")) return true;
  return p.split("/").some((part) => part === "node_modules" || part === ".git");
}

export class Project {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  /** Project-relative paths with forward slashes, sorted. */
  glob(patterns: string[]): string[] {
    const found = globSync(patterns, { cwd: this.root, exclude: (p) => skipped(String(p)) });
    return [...new Set(found.map(toPosix))].filter((p) => this.isFile(p)).sort();
  }

  read(path: string): string {
    return readFileSync(this.abs(path), "utf8").replace(/^\uFEFF/, "");
  }

  lines(path: string): string[] {
    return this.read(path).split(/\r?\n/);
  }

  /** When a project file was last modified, as an ISO date-time, or null if it cannot be read. */
  modified(path: string): string | null {
    try {
      return statSync(this.abs(path)).mtime.toISOString();
    } catch {
      return null;
    }
  }

  exists(path: string): boolean {
    return this.isFile(path);
  }

  isFile(path: string): boolean {
    try {
      const abs = this.abs(path);
      return existsSync(abs) && statSync(abs).isFile();
    } catch {
      return false;
    }
  }

  /** The absolute path. Throws when the path would leave the project. */
  abs(path: string): string {
    const abs = join(this.root, path);
    const rel = relative(this.root, abs);
    if (rel.startsWith("..") || isAbsolute(rel)) throw new Error(`outside the project: ${path}`);
    return abs;
  }
}

export function toPosix(path: string): string {
  return path.split(sep).join("/");
}

