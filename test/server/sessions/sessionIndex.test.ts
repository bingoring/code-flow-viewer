import { describe, it, expect, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { scratch } from "../../helpers/scratch";
import { SessionBuilder } from "../../helpers/sessionBuilder";
import { dataDirPaths, ensureDataDir } from "../../../src/server/dataDir";
import { migrate, openDatabase } from "../../../src/server/store/db";
import { SessionIndex } from "../../../src/server/sessions/sessionIndex";
import { continueSummary, SUMMARY_VERSION } from "../../../src/server/sessions/summary";

const s = scratch();
let t: TestHome;
afterEach(() => { t?.cleanup(); s.cleanup(); });

function setup(opts: ConstructorParameters<typeof SessionIndex>[1] = {}) {
  t = makeTestHome();
  const d = dataDirPaths(t.home);
  ensureDataDir(d);
  const db: DatabaseSync = s.db(openDatabase(d.db));
  migrate(db);
  const calls: { file: string; offset: number }[] = [];
  const summarize: typeof continueSummary = (file, offset, state, o) => {
    calls.push({ file, offset });
    return continueSummary(file, offset, state, o);
  };
  const index = new SessionIndex(db, { summarize, ...opts });
  return { db, index, calls };
}

const CWD = "/w/root";
const sessionIn = (b: SessionBuilder) => b.write();
const rowCount = (db: DatabaseSync) => (db.prepare("SELECT count(*) AS n FROM session_index").get() as { n: number }).n;

describe("SessionIndex", () => {
  it("R62: unchanged files are not read again", async () => {
    const { index, calls } = setup();
    const w = sessionIn(new SessionBuilder({ home: t.home, cwd: CWD }).user("one"));
    const first = await index.refresh([w.projectDir]);
    const second = await index.refresh([w.projectDir]);
    expect(calls).toHaveLength(1);
    expect(second.summaries).toEqual(first.summaries);
    expect(first.summaries[0]).toMatchObject({ instructionCount: 1, cwds: [CWD], sizeBytes: expect.any(Number) });
  });

  it("R62: an appended file continues from offset", async () => {
    const { index, calls } = setup();
    const b = new SessionBuilder({ home: t.home, cwd: CWD }).user("one").user("two");
    const w = b.write();
    expect((await index.refresh([w.projectDir])).summaries[0]!.instructionCount).toBe(2);
    const third = new SessionBuilder({ home: t.home, cwd: CWD }).user("three").content();
    const line = third.trimEnd();
    const half = Math.floor(line.length / 2);
    const secondEnd = readFileSync(w.file).length;
    appendFileSync(w.file, line.slice(0, half));
    expect((await index.refresh([w.projectDir])).summaries[0]!.instructionCount).toBe(2);
    appendFileSync(w.file, line.slice(half) + "\n");
    expect((await index.refresh([w.projectDir])).summaries[0]!.instructionCount).toBe(3);
    expect(calls.at(-1)!.offset).toBe(secondEnd);
    expect(calls.at(-1)!.offset).toBeGreaterThan(0);
  });

  it("R62: a small file whose already-read bytes changed is read from zero", async () => {
    const { index, calls } = setup();
    const w = sessionIn(new SessionBuilder({ home: t.home, cwd: CWD }).user("one"));
    await index.refresh([w.projectDir]);
    const text = readFileSync(w.file, "utf8");
    writeFileSync(w.file, text.replace("one", "uno") + text.replace("one", "xxx"));
    const r = await index.refresh([w.projectDir]);
    expect(calls.at(-1)!.offset).toBe(0);
    expect(r.summaries[0]!.firstPrompt).toBe("uno");
  });

  it("R62: a file whose first 4096 bytes changed is read from zero", async () => {
    const { index, calls } = setup();
    const b = new SessionBuilder({ home: t.home, cwd: CWD });
    for (let i = 0; i < 40; i++) b.user(`message number ${i} ${"y".repeat(100)}`);
    const w = b.write();
    await index.refresh([w.projectDir]);
    const text = readFileSync(w.file, "utf8");
    writeFileSync(w.file, text.replace("message number 0", "message number Z") + "\n");
    await index.refresh([w.projectDir]);
    expect(calls.at(-1)!.offset).toBe(0);
  });

  it("R380: a file whose last read line was taken back is read from zero, though its first 4096 bytes are the same", async () => {
    const { index, calls } = setup();
    const b = new SessionBuilder({ home: t.home, cwd: CWD });
    for (let i = 0; i < 40; i++) b.assistant(`${i} ${"y".repeat(200)}`);
    b.user("taken back");
    const w = b.write();
    await index.refresh([w.projectDir]);
    const kept = readFileSync(w.file, "utf8").trimEnd().split("\n").slice(0, -1).join("\n") + "\n";
    const more = new SessionBuilder({ home: t.home, cwd: CWD }).user(`new ${"z".repeat(600)}`).user("newer").content();
    writeFileSync(w.file, kept + more);
    const r = await index.refresh([w.projectDir]);
    expect(calls.at(-1)!.offset).toBe(0);
    expect(r.summaries[0]).toMatchObject({ instructionCount: 2 });
  });

  it("R62: two refreshes started together summarize each file once", async () => {
    const { index, calls } = setup();
    const w = sessionIn(new SessionBuilder({ home: t.home, cwd: CWD }).user("one"));
    const [a, b] = await Promise.all([index.refresh([w.projectDir]), index.refresh([w.projectDir])]);
    expect(calls).toHaveLength(1);
    expect(a.summaries).toEqual(b.summaries);
  });

  it("R62: deleting vanished rows leaves a folder whose name matches as a LIKE pattern alone (a_b vs axb)", async () => {
    const { db, index } = setup();
    const w1 = sessionIn(new SessionBuilder({ home: t.home, cwd: CWD, projectDir: "a_b" }).user("one"));
    const w2 = sessionIn(new SessionBuilder({ home: t.home, cwd: CWD, projectDir: "axb" }).user("two"));
    await index.refresh([w1.projectDir, w2.projectDir]);
    rmSync(w1.file);
    await index.refresh([w1.projectDir]);
    const files = (db.prepare("SELECT file FROM session_index").all() as { file: string }[]).map((r) => r.file);
    expect(files).toEqual([w2.file]);
  });

  it("R62: rows of vanished files are deleted", async () => {
    const { db, index } = setup();
    const w = sessionIn(new SessionBuilder({ home: t.home, cwd: CWD }).user("one"));
    await index.refresh([w.projectDir]);
    expect(rowCount(db)).toBe(1);
    rmSync(w.file);
    expect((await index.refresh([w.projectDir])).summaries).toEqual([]);
    expect(rowCount(db)).toBe(0);
  });

  it("R62: an unreadable file is skipped and counted", async () => {
    const { index } = setup();
    const w = sessionIn(new SessionBuilder({ home: t.home, cwd: CWD }).user("one"));
    chmodSync(w.file, 0o000);
    try {
      const r = await index.refresh([w.projectDir]);
      expect(r).toEqual({ summaries: [], skippedFiles: 1 });
    } finally {
      chmodSync(w.file, 0o644);
    }
  });

  it.each([["a link", "before"], ["a FIFO", "before"], ["a link", "after"], ["a FIFO", "after"]])("R381: a session file that became %s after its folder was listed, %s it was read, is skipped and its row stays", async (kind, when) => {
    const t2 = makeTestHome();
    try {
      const db2 = s.db(openDatabase(join(s.dir("cfv-ix-"), "i.db")));
      migrate(db2);
      const b = new SessionBuilder({ home: t2.home, cwd: "/w" });
      b.user("go");
      const { file } = b.write();
      const index = new SessionIndex(db2);
      expect((await index.refresh([join(file, "..")])).summaries).toHaveLength(1);
      const changed = new SessionIndex(db2, {
        summarize: async (...args) => {
          const read = when === "after" ? await continueSummary(...args) : null;
          rmSync(file);
          if (kind === "a link") symlinkSync(join(t2.home, "x.jsonl"), file);
          else execFileSync("mkfifo", [file]);
          return read ?? continueSummary(...args);
        },
      });
      writeFileSync(join(t2.home, "x.jsonl"), readFileSync(file));
      appendFileSync(file, "{}\n");
      expect(await changed.refresh([join(file, "..")])).toEqual({ summaries: [], skippedFiles: 1 });
      expect(db2.prepare("SELECT count(*) AS n FROM session_index").get()).toEqual({ n: 1 });
    } finally {
      t2.cleanup();
    }
  }, 5000);

  it("R381: so is one that became a link to a file with the size and the time that are stored of it", async () => {
    const first = (n: string) => new SessionBuilder({ home: t.home, cwd: CWD, sessionId: `${n.repeat(8)}-0000-4000-8000-000000000000` }).user("one").write();
    let swap = (): void => {};
    const { index } = setup({ summarize: (...args) => { swap(); return continueSummary(...args); } });
    const [a, b] = [first("a"), first("b")];
    expect((await index.refresh([a.projectDir])).summaries).toHaveLength(2);
    const other = join(t.home, "x.jsonl");
    writeFileSync(other, readFileSync(b.file));
    for (const f of [b.file, other]) utimesSync(f, 1_760_000_000, 1_760_000_000);
    await index.refresh([a.projectDir]);
    // It is changed while the file before it is read, so after the folder was listed.
    appendFileSync(a.file, "{}\n");
    swap = () => { rmSync(b.file); symlinkSync(other, b.file); };
    const { summaries, skippedFiles } = await index.refresh([a.projectDir]);
    expect([summaries.map((x) => x.file), skippedFiles]).toEqual([[a.file], 1]);
  });

  it("R62: a refresh whose index write throws rejects, and the next refresh still runs", async () => {
    let boom = true;
    const { index } = setup({
      writeBatch: (db, rows) => {
        if (boom) { boom = false; throw new Error("write failed"); }
        db.exec("BEGIN");
        for (const r of rows) {
          db.prepare("INSERT OR REPLACE INTO session_index VALUES (?,?,?,?,?,?,?,?)").run(r.file, r.size, r.mtimeMs, r.offset, r.prefixSha256, r.summaryVersion, JSON.stringify(r.state), r.scannedAt);
        }
        db.exec("COMMIT");
      },
    });
    const w = sessionIn(new SessionBuilder({ home: t.home, cwd: CWD }).user("one"));
    const first = index.refresh([w.projectDir]);
    const second = index.refresh([w.projectDir]);
    await expect(first).rejects.toThrow("write failed");
    expect((await second).summaries).toHaveLength(1);
  });

  it("R62: an unreadable project folder keeps its rows; a file whose stat fails keeps its row", async () => {
    const { db, index } = setup();
    const w = sessionIn(new SessionBuilder({ home: t.home, cwd: CWD }).user("one"));
    await index.refresh([w.projectDir]);
    // A folder that cannot be listed is not in `listed`, so nothing is deleted.
    expect(await index.refresh([join(t.home, "nowhere")])).toEqual({ summaries: [], skippedFiles: 0 });
    expect(rowCount(db)).toBe(1);
    // stat fails: the file is a dangling symlink-free race, so make it with a dangling link replaced after listing is not possible;
    // use a file that exists in the listing but whose parent permission blocks stat.
    chmodSync(w.projectDir, 0o444); // listable, but entries cannot be stat-ed
    try {
      const r = await index.refresh([w.projectDir]);
      expect(r.skippedFiles).toBe(1);
      expect(rowCount(db)).toBe(1);
    } finally {
      chmodSync(w.projectDir, 0o755);
    }
  });

  it("R62: a row with another summary_version or unparsable state_json is read from zero", async () => {
    const { db, index, calls } = setup();
    const w = sessionIn(new SessionBuilder({ home: t.home, cwd: CWD }).user("one"));
    await index.refresh([w.projectDir]);
    db.prepare("UPDATE session_index SET summary_version = ?").run(SUMMARY_VERSION + 1);
    await index.refresh([w.projectDir]);
    expect(calls.map((c) => c.offset)).toEqual([0, 0]);
    db.prepare("UPDATE session_index SET state_json = ?").run("{not json");
    await index.refresh([w.projectDir]);
    expect(calls.map((c) => c.offset)).toEqual([0, 0, 0]);
    expect((db.prepare("SELECT summary_version AS v FROM session_index").get() as { v: number }).v).toBe(SUMMARY_VERSION);
  });

  it("R62/R65: a row stored by summary version 1 (marker replies counted as instructions) is read again from zero", async () => {
    const { db, index, calls } = setup();
    const b = new SessionBuilder({ home: t.home, cwd: CWD }).user("real").user("[Request interrupted by user]").user("second");
    const w = sessionIn(b);
    await index.refresh([w.projectDir]);
    // What version 1 stored for this file: the marker reply counted as an instruction.
    const old = JSON.parse((db.prepare("SELECT state_json AS j FROM session_index").get() as { j: string }).j);
    db.prepare("UPDATE session_index SET summary_version = 1, state_json = ?").run(JSON.stringify({ ...old, instructionCount: 3 }));
    const r = await index.refresh([w.projectDir]);
    expect(calls.map((c) => c.offset)).toEqual([0, 0]);
    expect(r.summaries[0]!.instructionCount).toBe(2);
  });

  it("R62: a row whose state_json lacks or mistypes a field the summary needs is read from zero", async () => {
    const { db, index, calls } = setup();
    const w = sessionIn(new SessionBuilder({ home: t.home, cwd: CWD }).user("one"));
    await index.refresh([w.projectDir]);
    const good = JSON.parse((db.prepare("SELECT state_json AS j FROM session_index").get() as { j: string }).j) as Record<string, unknown>;
    const broken: Record<string, unknown>[] = [
      { unknownTypes: undefined },
      { unknownTypes: { relocated: "2" } },
      { unknownTypes: [] },
      { cwds: [1] },
      { badLines: "0" },
      { oversizedLines: undefined },
      { unknownRecords: -1 },
      { instructionCount: 1.5 },
      { firstPrompt: undefined },
      { startedAt: 5 },
      { customTitle: 7 },
      { summaryTitle: undefined },
    ];
    for (const [i, change] of broken.entries()) {
      db.prepare("UPDATE session_index SET state_json = ?").run(JSON.stringify({ ...good, ...change }));
      const r = await index.refresh([w.projectDir]);
      expect([i, calls.length, calls[calls.length - 1]!.offset]).toEqual([i, i + 2, 0]);
      expect(r.summaries[0]).toMatchObject({ instructionCount: 1, cwds: [CWD] });
    }
  });

  it("R62: an appended file whose row lacks unknownTypes is read from zero, not skipped for good", async () => {
    const { db, index } = setup();
    const w = sessionIn(new SessionBuilder({ home: t.home, cwd: CWD }).user("one"));
    await index.refresh([w.projectDir]);
    const st = JSON.parse((db.prepare("SELECT state_json AS j FROM session_index").get() as { j: string }).j) as Record<string, unknown>;
    delete st.unknownTypes;
    db.prepare("UPDATE session_index SET state_json = ?").run(JSON.stringify(st));
    appendFileSync(w.file, JSON.stringify({ type: "user", timestamp: "2026-01-01T00:01:00.000Z", cwd: CWD, message: { role: "user", content: "two" } }) + "\n");
    for (let i = 0; i < 2; i++) {
      const r = await index.refresh([w.projectDir]);
      expect(r.skippedFiles).toBe(0);
      expect(r.summaries[0]!.instructionCount).toBe(2);
    }
  });

  it("R62: a database error while reading a row is not a skipped file: refresh rejects", async () => {
    const { db } = setup();
    const w = sessionIn(new SessionBuilder({ home: t.home, cwd: CWD }).user("one"));
    const failing = new Proxy(db, {
      get(target, prop) {
        if (prop === "prepare") {
          return (sql: string) => {
            if (sql.includes("WHERE file = ?")) throw new Error("row read failed");
            return target.prepare(sql);
          };
        }
        const v: unknown = Reflect.get(target, prop);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    const index = new SessionIndex(failing);
    await expect(index.refresh([w.projectDir])).rejects.toThrow("row read failed");
  });

  it("R62: rows are written in batches of batchSize", async () => {
    const sizes: number[] = [];
    const { index } = setup({ batchSize: 2, writeBatch: (_db, rows) => void sizes.push(rows.length) });
    const dir = join(t.home, ".claude", "projects", "p");
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 5; i++) new SessionBuilder({ home: t.home, cwd: CWD, projectDir: "p" }).user(`m${i}`).write();
    await index.refresh([dir]);
    expect(sizes).toEqual([2, 2, 1]);
  });
});
