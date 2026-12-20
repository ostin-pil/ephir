// Builds the demo project into a git repository of its own, with a made-up
// history: the studio's November, commit by commit, so the timeline has
// rulings proposed and accepted, plates added, and sessions that list their
// commits. Every word is the demo's own. The same demo always gives the same
// commit hashes, which is how the demo's session logs can name them.
//
//   node scripts/demo-history.ts [--out .cache/demo-history]
//
// The result is the demo as it is in demo/, plus its .git. Point ephir at it:
// `npm start -- .cache/demo-history`.

import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const DEMO = join(import.meta.dirname, "..", "demo");

interface Step {
  at: string;
  subject: string;
  /** Files to write, by project path: their text, or null to copy the demo's own. */
  files: Record<string, string | null>;
  /** A session log written after the commits since the last one, naming them. */
  session?: string;
}

/** A demo file, with its line endings made LF so the hashes do not depend on the checkout. */
function demo(path: string): string {
  return readFileSync(join(DEMO, path), "utf8").replace(/\r\n/g, "\n");
}

function cut(text: string, before: string): string {
  const at = text.indexOf(before);
  if (at < 0) throw new Error(`the demo has changed: "${before}" is gone`);
  return text.slice(0, at);
}

function swap(text: string, from: string, to: string): string {
  if (!text.includes(from)) throw new Error(`the demo has changed: "${from}" is gone`);
  return text.replace(from, to);
}

function steps(): Step[] {
  const decisions = demo("docs/decisions.md");
  const firstThree = cut(decisions, "### D-004").replace("\nSuperseded by D-004 once the first plates were inked.", "");
  const withD004 = cut(decisions, "## Proposed");
  const proposedD006 = "**D-006.** The cover is cut from coloured gels, like the moths of I-05.\n";
  const briefs = demo("docs/briefs.md");
  const rows = briefs.split("\n");
  const briefsUpTo = (n: number) => rows.filter((r) => !/^\| B\d/.test(r) || Number(/^\| B(\d+)/.exec(r)![1]) <= n).join("\n");
  const ledger = demo("assets/ledger.jsonl").split("\n").filter(Boolean);
  const ledgerUpTo = (n: number) => ledger.slice(0, n).join("\n") + "\n";

  return [
    {
      at: "2026-11-01T10:12:00+00:00",
      subject: "start the guide: the style, the first works and three rulings",
      files: {
        "README.md": null,
        "ephir.json": null,
        "docs/style.md": null,
        "docs/inspirations.md": cut(demo("docs/inspirations.md"), "## Later finds").trimEnd() + "\n",
        "docs/decisions.md": firstThree.replaceAll("(accepted)", "(proposed)").replace("(superseded)", "(proposed)").trimEnd() + "\n",
      },
    },
    {
      at: "2026-11-02T15:40:00+00:00",
      subject: "accept D-001 to D-003; the first sketch",
      files: {
        "docs/decisions.md": firstThree.replace("(superseded)", "(accepted)").trimEnd() + "\n",
        "docs/briefs.md": swap(briefsUpTo(2), "| B1 | Plate 1, the ember hawk | done |", "| B1 | Plate 1, the ember hawk | open |").replace("| B2 | Plate 2, the fogwing | done |", "| B2 | Plate 2, the fogwing | open |"),
        "assets/plates/plate-01-sketch.svg": null,
        "assets/ledger.jsonl": ledgerUpTo(1),
      },
      session: "sessions/2026-11-02_session_1.md",
    },
    {
      at: "2026-11-09T11:05:00+00:00",
      subject: "ink plate 1",
      files: {
        "assets/plates/plate-01.svg": null,
        "assets/ledger.jsonl": ledgerUpTo(2),
        "docs/plates.md": cut(demo("docs/plates.md"), "## Plate 2").trimEnd() + "\n",
        "docs/briefs.md": swap(briefsUpTo(2), "| B2 | Plate 2, the fogwing | done |", "| B2 | Plate 2, the fogwing | open |"),
      },
    },
    {
      at: "2026-11-14T09:30:00+00:00",
      subject: "propose D-004: moths at rest on their food plant",
      files: {
        "docs/decisions.md": withD004
          .replace("\nSuperseded by D-004 once the first plates were inked.", "")
          .replace("(superseded)", "(accepted)")
          .replace("### D-004 Moths are shown at rest on their food plant (accepted)", "### D-004 Moths are shown at rest on their food plant (proposed)")
          .trimEnd() + "\n",
      },
    },
    {
      at: "2026-11-16T16:20:00+00:00",
      subject: "accept D-004; D-002 is superseded",
      files: { "docs/decisions.md": withD004.trimEnd() + "\n" },
      session: "sessions/2026-11-16_session_2.md",
    },
    {
      at: "2026-11-20T13:45:00+00:00",
      subject: "plate 2 and the fogwing model; two new works",
      files: {
        "assets/plates/plate-02.svg": null,
        "assets/models/fogwing.glb": null,
        "assets/ledger.jsonl": null,
        "docs/plates.md": null,
        "docs/inspirations.md": null,
        "docs/briefs.md": briefsUpTo(3),
        "docs/decisions.md": cut(decisions, "## Rejected") + proposedD006,
      },
    },
    {
      at: "2026-11-30T17:10:00+00:00",
      subject: "reject D-006",
      files: { "docs/decisions.md": null, "docs/briefs.md": null },
      session: "sessions/2026-11-30_session_3.md",
    },
  ];
}

/** Every file in the demo, by project path. */
function demoFiles(dir = DEMO, prefix = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSorted(dir)) {
    const path = prefix + entry.name;
    if (entry.isDirectory()) out.push(...demoFiles(join(dir, entry.name), `${path}/`));
    else out.push(path);
  }
  return out;
}

function readdirSorted(dir: string) {
  return readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
}

const TEXT = /\.(md|json|jsonl|svg|txt)$/i;

function demoBytes(path: string): Buffer {
  return TEXT.test(path) ? Buffer.from(demo(path), "utf8") : readFileSync(join(DEMO, path));
}

const WHO = "Fernhollow studio <studio@fernhollow.invalid>";

/**
 * Builds the history into `out`, which is emptied first, and answers each
 * commit's hash and subject, oldest first. The whole history goes through one
 * `git fast-import`, since on Windows each git call costs tens of
 * milliseconds; the commits it makes are the ones `git commit` would, hash
 * for hash.
 */
export async function buildDemoHistory(out: string): Promise<{ hash: string; subject: string }[]> {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const git = (args: string[]) => {
    const run = spawnSync("git", ["-c", "core.autocrlf=false", "-c", "init.defaultBranch=main", ...args], { cwd: out, encoding: "utf8", windowsHide: true });
    if (run.status !== 0) throw new Error(`git ${args[0]}: ${run.stderr || run.error?.message}`);
  };
  git(["init", "--quiet"]);

  const importer = spawn("git", ["fast-import", "--quiet", "--done"], { cwd: out, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  importer.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
  const exited = new Promise<number>((done) => importer.on("close", (code) => done(code ?? 1)));
  // Answers to `get-mark` come back on stdout, one line each, in order.
  const lines = createInterface({ input: importer.stdout })[Symbol.asyncIterator]();
  const send = (data: string | Buffer) => importer.stdin.write(data);
  const data = (bytes: Buffer) => {
    send(`data ${bytes.length}\n`);
    send(bytes);
    send("\n");
  };

  const tree = new Map<string, Buffer>();
  const commits: { hash: string; subject: string }[] = [];
  let unlogged: { hash: string; subject: string }[] = [];
  let mark = 0;
  const commit = async (subject: string, at: string, files: Map<string, Buffer>) => {
    const when = `${Date.parse(at) / 1000} +0000`;
    send(`commit refs/heads/main\nmark :${++mark}\nauthor ${WHO} ${when}\ncommitter ${WHO} ${when}\n`);
    data(Buffer.from(`${subject}\n`, "utf8"));
    for (const [path, bytes] of files) {
      send(`M 100644 inline ${path}\n`);
      data(bytes);
      tree.set(path, bytes);
    }
    send(`\nget-mark :${mark}\n`);
    const answer = await lines.next();
    if (answer.done) throw new Error(`git fast-import stopped: ${stderr}`);
    const made = { hash: String(answer.value).trim(), subject };
    commits.push(made);
    unlogged.push(made);
  };

  for (const step of steps()) {
    const files = new Map(Object.entries(step.files).map(([path, text]) => [path, text === null ? demoBytes(path) : Buffer.from(text, "utf8")]));
    await commit(step.subject, step.at, files);
    if (step.session) {
      // The log names the commits since the last log, as a session's own log does.
      const log = demo(step.session).replace(/## Commits\n[\s\S]*$/, `## Commits\n\n${unlogged.map((c) => `${c.hash.slice(0, 7)} ${c.subject}`).join("\n")}\n`);
      const date = /\d{4}-\d{2}-\d{2}/.exec(step.session)![0];
      await commit(`docs(sessions): add the log of ${/session_\d+/.exec(step.session)![0].replace("_", " ")}`, `${date}T18:00:00+00:00`, new Map([[step.session, Buffer.from(log, "utf8")]]));
      unlogged = [];
    }
  }

  // Anything the story left out, so the result is the demo as it stands.
  const logs = new Set(steps().flatMap((s) => (s.session ? [s.session] : [])));
  const rest = new Map<string, Buffer>();
  for (const path of demoFiles()) {
    const bytes = demoBytes(path);
    if (!logs.has(path) && !tree.get(path)?.equals(bytes)) rest.set(path, bytes);
  }
  if (rest.size) await commit("the rest of the guide as it stands", "2026-12-01T10:00:00+00:00", rest);

  send("done\n");
  importer.stdin.end();
  if ((await exited) !== 0) throw new Error(`git fast-import failed: ${stderr}`);
  // Check the history out, with the line endings it was written with.
  git(["reset", "--hard", "--quiet"]);
  return commits;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { out: { type: "string", default: ".cache/demo-history" } } });
  const out = resolve(values.out!);
  const commits = await buildDemoHistory(out);
  for (const c of commits) console.log(`${c.hash.slice(0, 7)} ${c.subject}`);
  console.log(`\n${commits.length} commits in ${out}`);
}
