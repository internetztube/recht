/**
 * Publishes the full text of court decisions:
 * <country>/caselaw/<language>/<court>/<year>/<month>/<id>.md
 *
 * Only new or changed files are written, straight into git, so a weekly run adds one small commit per
 * court and never needs the earlier texts on disk.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Country } from "./countries/index.ts";
import { COMMITTER, SOURCES } from "./store.ts";
import { git } from "./sync.ts";

const KEEP = ["id", "ecli", "court", "docket", "decided", "summary", "norms", "keywords", "source_url"];
const ABBREVIATED = /§|\bAbs\b|\bArt\b|\bZ \d/;

/**
 * The sources repeat a paragraph that contains legal abbreviations in spelled-out form, directly after
 * it ("… § 16 Abs 8 MRG.… Paragraph 16, Absatz 8, MRG."). Returns the paragraph without the repetition.
 * It is cut only where the second part demonstrably starts or ends like the first.
 */
export function single(line: string): string {
  if (line.length < 60 || !line.includes("Paragraph") && !line.includes("Absatz") && !line.includes("Artikel") && !line.includes("Ziffer")) return line;
  const from = Math.floor(line.length * 0.25);
  const to = Math.ceil(line.length * 0.55);
  const candidates: number[] = [];
  const head = line.slice(0, 16);
  if (!ABBREVIATED.test(head)) for (let p = line.indexOf(head, from); p >= 0 && p <= to; p = line.indexOf(head, p + 1)) candidates.push(p);
  const tail = line.slice(-16);
  if (!/Paragraph|Absatz|Artikel|Ziffer/.test(tail)) for (let p = line.indexOf(tail, from - 16); p >= 0 && p + 16 <= to; p = line.indexOf(tail, p + 1)) candidates.push(p + 16);
  for (const p of candidates) {
    const first = line.slice(0, p);
    const second = line.slice(p);
    if (ABBREVIATED.test(first) && !second.includes("§") && second.length >= first.length) return first;
  }
  return line;
}

/** A decision in our format: the fields that identify it, then the text. */
export function convert(country: Country, court: string, content: string): { path: string; text: string } | undefined {
  const end = content.indexOf("\n---\n");
  if (!content.startsWith("---\n") || end < 0) return undefined;
  const head: Record<string, unknown> = {};
  for (const line of content.slice(4, end).split("\n")) {
    const i = line.indexOf(": ");
    try {
      head[line.slice(0, i)] = JSON.parse(line.slice(i + 2));
    } catch {
      // not a value we keep
    }
  }
  if (typeof head.id !== "string") return undefined;
  head.court = court;
  if (typeof head.keywords === "string") head.keywords = head.keywords.split(/\s+/).join(" ");
  const note = content.slice(end + 5).match(/^(?:Leitsatz|Rechtssatz)\n([^\n]+)/m)?.[1];
  if (note) head.summary = note.split(/\s+/).filter(Boolean).join(" ");
  const fields = [...KEEP.filter((k) => head[k] !== undefined && head[k] !== "").map((k) => `${k}: ${JSON.stringify(head[k])}`),
    `country: "${country.code}"`, `language: "${country.language}"`, `language_status: "${country.languageStatus}"`];
  const body = content.slice(end + 5).split(/\r?\n/).map((l) => single(l.replace(/[ \t]+/g, " ").trimEnd()).trimEnd()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const day = String(head.decided ?? "");
  return { path: `${country.code}/caselaw/${country.language}/${court.toLowerCase()}/${day.slice(0, 4) || "0000"}/${day.slice(5, 7) || "00"}/${head.id}.md`, text: `---\n${fields.join("\n")}\n---\n\n${body}\n` };
}

export async function decisions(selected: Country[], target: string, branch: string): Promise<void> {
  const exists = Boolean(git(target, "branch", "--list", branch));
  const old = new Map<string, string>();
  if (exists) {
    for (const line of git(target, "ls-tree", "-r", branch).split("\n")) {
      const [info, path] = line.split("\t");
      if (path) old.set(path, info.split(" ")[2]);
    }
  }
  const importer = spawn("git", ["fast-import", "--quiet", "--date-format=now"], { cwd: target, stdio: ["pipe", "inherit", "inherit"] });
  const send = async (data: string | Buffer) => {
    if (!importer.stdin.write(data)) await once(importer.stdin, "drain");
  };
  const today = new Date().toISOString().slice(0, 10);
  const who = `${COMMITTER} now`;
  let first = true;
  for (const country of selected) {
    for (const repo of country.caselawSources) {
      const root = join(SOURCES, repo, "decisions");
      if (!existsSync(root)) continue;
      for (const folder of readdirSync(root)) {
        const changes: Buffer[] = [];
        let count = 0;
        let seen = 0;
        for (const y of readdirSync(join(root, folder))) {
          for (const f of readdirSync(join(root, folder, y))) {
            if (!f.endsWith(".md")) continue;
            const d = convert(country, country.courts[folder] ?? folder, readFileSync(join(root, folder, y, f), "utf8"));
            if (!d) continue;
            seen++;
            const data = Buffer.from(d.text);
            if (old.get(d.path) === createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex")) continue;
            changes.push(Buffer.from(`M 100644 inline ${d.path}\ndata ${data.length}\n`), data, Buffer.from("\n"));
            count++;
          }
        }
        console.log(`${country.code}/${country.courts[folder] ?? folder}: ${seen} decisions, ${count} new or changed`);
        if (!count) continue;
        const message = `${country.courts[folder] ?? folder}: ${count} decisions new or changed, as of ${today}\n`;
        await send(`commit refs/heads/${branch}\nauthor ${who}\ncommitter ${who}\ndata ${Buffer.byteLength(message)}\n${message}\n${first && exists ? `from refs/heads/${branch}^0\n` : ""}`);
        first = false;
        for (const c of changes) await send(c);
        await send("\n");
      }
    }
  }
  importer.stdin.end();
  const [code] = await once(importer, "close");
  if (code) throw new Error(`git fast-import failed with code ${code}`);
}
