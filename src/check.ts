/**
 * Checks what is about to be published: every link between our files leads somewhere, every act can be
 * read back, no file is too large to read in one go and no folder too large to browse.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { ROOT, readAct } from "./store.ts";

/** Assistant files are cut at 24,000 characters; a list of parts may be longer, but not without bound. */
const MAX_FILE = 200_000;
/** A web interface lists at most this many entries of a folder. */
const MAX_FOLDER = 1000;

function* walk(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.isDirectory()) yield* walk(path);
    else yield path;
  }
}

export function check(base: string): void {
  const prefix = `${base.replace(/\/+$/, "")}/`;
  const problems: string[] = [];
  const report = (kind: string, detail: string) => {
    if (problems.length < 40) problems.push(`${kind}: ${detail}`);
    counts[kind] = (counts[kind] ?? 0) + 1;
  };
  const counts: Record<string, number> = {};
  // Files that are in the repository but not checked out (decisions in a partial checkout).
  const tracked = new Set(execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28 }).split("\n"));
  const exists = (path: string) => tracked.has(path) || existsSync(join(ROOT, path));
  // Links to a file as it was in a commit: "<commit>:<path>" -> the file that holds the link.
  const past = new Map<string, string>();
  const versioned = prefix.replace(/[^/]+\/$/, "");
  let files = 0;
  let links = 0;
  let acts = 0;
  for (const area of readdirSync(ROOT, { withFileTypes: true }).filter((d) => d.isDirectory() && /^[a-z]{2}$/.test(d.name)).map((d) => d.name)) {
    const ai = join(ROOT, area, "ai");
    for (const file of existsSync(ai) ? walk(ai) : []) {
      if (!file.endsWith(".md")) continue;
      const content = readFileSync(file, "utf8");
      files++;
      if (content.length > MAX_FILE) report("file too large", `${file.slice(ROOT.length + 1)} (${content.length} characters)`);
      for (const m of content.matchAll(/\]\((https?:[^)\s]+)\)/g)) {
        const old = m[1].startsWith(versioned) && m[1].slice(versioned.length).match(/^([0-9a-f]{40})\/(.+)$/);
        if (old) past.set(`${old[1]}:${decodeURI(old[2])}`, file.slice(ROOT.length + 1));
        if (!m[1].startsWith(prefix)) continue;
        links++;
        const target = decodeURI(m[1].slice(prefix.length));
        if (!exists(target)) report("broken link", `${file.slice(ROOT.length + 1)} -> ${target}`);
      }
    }
    const law = join(ROOT, area, "law");
    for (const file of existsSync(law) ? walk(law) : []) {
      if (!file.endsWith(".md")) continue;
      acts++;
      try {
        const { head, provisions } = readAct(file);
        if (!head.title || !head.source_id || !head.source_url || !head.provision_url.includes("{id}") || !provisions.length) report("incomplete act", file.slice(ROOT.length + 1));
        if (provisions.some((p) => !p.label || !p.since || !p.text)) report("incomplete provision", file.slice(ROOT.length + 1));
      } catch (e) {
        report("unreadable act", `${file.slice(ROOT.length + 1)}: ${e}`);
      }
    }
  }
  if (past.size) {
    const answers = execFileSync("git", ["cat-file", "--batch-check=%(objecttype)"], { cwd: ROOT, encoding: "utf8", input: [...past.keys()].join("\n"), maxBuffer: 1 << 28 }).split("\n");
    [...past].forEach(([target, file], i) => answers[i] === "blob" || report("broken link to an earlier version", `${file} -> ${target}`));
    links += past.size;
  }
  // Folders of the law book and of the decisions must stay browsable.
  const sizes = new Map<string, number>();
  for (const path of tracked) {
    if (!/^[a-z]{2}\/(law|caselaw)\//.test(path)) continue;
    const dir = path.slice(0, path.lastIndexOf("/"));
    sizes.set(dir, (sizes.get(dir) ?? 0) + 1);
  }
  for (const [dir, n] of sizes) if (n > MAX_FOLDER) report("folder too large", `${dir} (${n} files)`);
  for (const name of ["start.md", "llms.txt"]) if (!existsSync(join(ROOT, name)) || !statSync(join(ROOT, name)).size) report("missing", name);

  console.log(`checked ${files} files for assistants with ${links} links, ${acts} acts, ${sizes.size} folders`);
  if (problems.length) {
    console.log(problems.join("\n"));
    console.log(Object.entries(counts).map(([k, n]) => `${n} × ${k}`).join(", "));
    process.exit(1);
  }
}
