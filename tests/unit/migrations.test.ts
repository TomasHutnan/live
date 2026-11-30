import { mkdtempSync, readdirSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { migrate } from "../../src/server/db.ts";

const all = join(import.meta.dirname, "..", "..", "migrations");

describe("003 codes", () => {
  it("turns each session into the active session of a code with its slug, keeping ink and questions", () => {
    // A database as it was before codes.
    const before = mkdtempSync(join(tmpdir(), "live-migrations-"));
    for (const file of readdirSync(all).filter((f) => f < "003")) copyFileSync(join(all, file), join(before, file));
    const db = new Database(":memory:");
    db.pragma("foreign_keys = ON");
    migrate(db, before);
    db.prepare("INSERT INTO decks VALUES ('d', 't', 'f', 'h', 1, 1)").run();
    db.prepare("INSERT INTO sessions (slug, deck_id, title, created_at, h) VALUES ('pb016', 'd', 'Week 1', 5, 3)").run();
    db.prepare("INSERT INTO items (id, session_slug, kind, h, v, step, data, created_at) VALUES ('i', 'pb016', 'text', 0, 0, -1, '{}', 1)").run();
    db.prepare("INSERT INTO questions (id, session_slug, text, h, v, created_at) VALUES ('q', 'pb016', 'why?', 0, 0, 1)").run();

    migrate(db, all);
    expect(db.prepare("SELECT slug FROM codes").all()).toEqual([{ slug: "pb016" }]);
    expect(db.prepare("SELECT id, title, h, active, code_id IS NOT NULL AS coded FROM sessions").get()).toEqual({
      id: "pb016",
      title: "Week 1",
      h: 3,
      active: 1,
      coded: 1,
    });
    expect(db.prepare("SELECT session_id FROM items").get()).toEqual({ session_id: "pb016" });
    expect(db.prepare("SELECT session_id FROM questions").get()).toEqual({ session_id: "pb016" });
    expect(db.pragma("foreign_key_check")).toEqual([]);
    // Deleting the session still takes its ink with it.
    db.prepare("DELETE FROM sessions").run();
    expect(db.prepare("SELECT COUNT(*) AS n FROM items").get()).toEqual({ n: 0 });
  });
});
