import type Database from "better-sqlite3";
import type { Item, ItemData, Position, Question } from "../shared/protocol.ts";

export interface Deck {
  id: string;
  title: string;
  filename: string;
  hash: string;
  size: number;
  uploadedAt: number;
}

/** A public address, like pb016. It shows its active session, if any. */
export interface Code {
  id: number;
  slug: string;
  createdAt: number;
}

/** One deck under one code, with its own ink, questions and position. */
export interface Session {
  id: string;
  codeId: number;
  /** The code's slug, which is the session's public address while it is active. */
  code: string;
  deckId: string;
  title: string;
  createdAt: number;
  active: boolean;
  position: Position;
}

interface SessionRow {
  id: string;
  code_id: number;
  code: string;
  deck_id: string;
  title: string;
  created_at: number;
  active: number;
  h: number;
  v: number;
  f: number;
}

interface CodeRow {
  id: number;
  slug: string;
  created_at: number;
}

const SESSION_SELECT = "SELECT s.*, c.slug AS code FROM sessions s JOIN codes c ON c.id = s.code_id";

interface DeckRow {
  id: string;
  title: string;
  filename: string;
  hash: string;
  size: number;
  uploaded_at: number;
}

interface ItemRow {
  id: string;
  kind: Item["kind"];
  h: number;
  v: number;
  step: number;
  data: string;
}

interface QuestionRow {
  id: string;
  text: string;
  h: number;
  v: number;
  answered_at: number | null;
  votes: number;
}

const QUESTION_SELECT = `
  SELECT q.id, q.text, q.h, q.v, q.answered_at, COUNT(v.voter) AS votes
  FROM questions q LEFT JOIN question_votes v ON v.question_id = q.id
  WHERE q.session_id = ? AND q.removed_at IS NULL`;

const toQuestion = (r: QuestionRow): Question => ({
  id: r.id,
  text: r.text,
  slide: { h: r.h, v: r.v },
  votes: r.votes,
  answered: r.answered_at !== null,
});

const toDeck = (r: DeckRow): Deck => ({
  id: r.id,
  title: r.title,
  filename: r.filename,
  hash: r.hash,
  size: r.size,
  uploadedAt: r.uploaded_at,
});

const toSession = (r: SessionRow): Session => ({
  id: r.id,
  codeId: r.code_id,
  code: r.code,
  deckId: r.deck_id,
  title: r.title,
  createdAt: r.created_at,
  active: r.active === 1,
  position: { h: r.h, v: r.v, f: r.f },
});

const toCode = (r: CodeRow): Code => ({ id: r.id, slug: r.slug, createdAt: r.created_at });

const toItem = (r: ItemRow): Item =>
  ({ id: r.id, kind: r.kind, h: r.h, v: r.v, step: r.step, data: JSON.parse(r.data) as ItemData }) as Item;

export class Store {
  constructor(private readonly db: Database.Database) {}

  // Decks

  deck(id: string): Deck | undefined {
    const row = this.db.prepare("SELECT * FROM decks WHERE id = ?").get(id) as DeckRow | undefined;
    return row && toDeck(row);
  }

  deckByHash(hash: string): Deck | undefined {
    const row = this.db.prepare("SELECT * FROM decks WHERE hash = ?").get(hash) as DeckRow | undefined;
    return row && toDeck(row);
  }

  decks(): Deck[] {
    const rows = this.db.prepare("SELECT * FROM decks ORDER BY uploaded_at DESC").all() as DeckRow[];
    return rows.map(toDeck);
  }

  insertDeck(deck: Deck): void {
    this.db
      .prepare("INSERT INTO decks (id, title, filename, hash, size, uploaded_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(deck.id, deck.title, deck.filename, deck.hash, deck.size, deck.uploadedAt);
  }

  renameDeck(id: string, title: string): void {
    this.db.prepare("UPDATE decks SET title = ? WHERE id = ?").run(title, id);
  }

  /** Removes the deck and every session on it, with their ink and questions. */
  deleteDeck(id: string): void {
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM sessions WHERE deck_id = ?").run(id);
      this.db.prepare("DELETE FROM decks WHERE id = ?").run(id);
    })();
  }

  // Codes

  code(slug: string): Code | undefined {
    const row = this.db.prepare("SELECT * FROM codes WHERE slug = ?").get(slug) as CodeRow | undefined;
    return row && toCode(row);
  }

  codeById(id: number): Code | undefined {
    const row = this.db.prepare("SELECT * FROM codes WHERE id = ?").get(id) as CodeRow | undefined;
    return row && toCode(row);
  }

  codes(): Code[] {
    const rows = this.db.prepare("SELECT * FROM codes ORDER BY slug").all() as CodeRow[];
    return rows.map(toCode);
  }

  insertCode(slug: string): Code {
    const result = this.db.prepare("INSERT INTO codes (slug, created_at) VALUES (?, ?)").run(slug, Date.now());
    return this.codeById(Number(result.lastInsertRowid))!;
  }

  renameCode(id: number, slug: string): void {
    this.db.prepare("UPDATE codes SET slug = ? WHERE id = ?").run(slug, id);
  }

  /** Removes the code and every session under it, with their ink and questions. */
  deleteCode(id: number): void {
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM sessions WHERE code_id = ?").run(id);
      this.db.prepare("DELETE FROM codes WHERE id = ?").run(id);
    })();
  }

  // Sessions

  session(id: string): Session | undefined {
    const row = this.db.prepare(`${SESSION_SELECT} WHERE s.id = ?`).get(id) as SessionRow | undefined;
    return row && toSession(row);
  }

  /** What the code's address shows now. */
  activeSession(codeSlug: string): Session | undefined {
    const row = this.db.prepare(`${SESSION_SELECT} WHERE c.slug = ? AND s.active = 1`).get(codeSlug) as
      | SessionRow
      | undefined;
    return row && toSession(row);
  }

  sessions(): Session[] {
    const rows = this.db.prepare(`${SESSION_SELECT} ORDER BY s.created_at DESC`).all() as SessionRow[];
    return rows.map(toSession);
  }

  sessionsForDeck(deckId: string): Session[] {
    const rows = this.db.prepare(`${SESSION_SELECT} WHERE s.deck_id = ? ORDER BY s.created_at`).all(deckId) as SessionRow[];
    return rows.map(toSession);
  }

  sessionsForCode(codeId: number): Session[] {
    const rows = this.db.prepare(`${SESSION_SELECT} WHERE s.code_id = ? ORDER BY s.created_at`).all(codeId) as SessionRow[];
    return rows.map(toSession);
  }

  /** Adds a session. An active one replaces whatever the code showed before. */
  insertSession(session: { id: string; codeId: number; deckId: string; title: string; active: boolean }): void {
    this.db.transaction(() => {
      if (session.active) this.db.prepare("UPDATE sessions SET active = 0 WHERE code_id = ?").run(session.codeId);
      this.db
        .prepare("INSERT INTO sessions (id, code_id, deck_id, title, created_at, active) VALUES (?, ?, ?, ?, ?, ?)")
        .run(session.id, session.codeId, session.deckId, session.title, Date.now(), session.active ? 1 : 0);
    })();
  }

  /**
   * Activates or deactivates a session. Activating one deactivates the code's
   * other session, whose id comes back so its audience can be moved on.
   */
  setActive(id: string, active: boolean): string | undefined {
    return this.db.transaction(() => {
      const session = this.session(id);
      if (!session) return undefined;
      let replaced: string | undefined;
      if (active) {
        const current = this.activeSession(session.code);
        if (current && current.id !== id) {
          replaced = current.id;
          this.db.prepare("UPDATE sessions SET active = 0 WHERE id = ?").run(current.id);
        }
      }
      this.db.prepare("UPDATE sessions SET active = ? WHERE id = ?").run(active ? 1 : 0, id);
      return replaced;
    })();
  }

  renameSession(id: string, title: string): void {
    this.db.prepare("UPDATE sessions SET title = ? WHERE id = ?").run(title, id);
  }

  /** Removes the session and, by cascade, its ink and questions. */
  deleteSession(id: string): void {
    this.db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
  }

  setPosition(id: string, p: Position): void {
    this.db.prepare("UPDATE sessions SET h = ?, v = ?, f = ? WHERE id = ?").run(p.h, p.v, p.f, id);
  }

  // Items

  liveItems(session: string): Item[] {
    const rows = this.db
      .prepare("SELECT id, kind, h, v, step, data FROM items WHERE session_id = ? AND deleted_at IS NULL ORDER BY rowid")
      .all(session) as ItemRow[];
    return rows.map(toItem);
  }

  itemCount(session: string): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS n FROM items WHERE session_id = ? AND deleted_at IS NULL")
      .get(session) as { n: number };
    return row.n;
  }

  /** Returns true when the id is new. A known id, even a deleted one, stays as it is. */
  addItem(session: string, item: Item): boolean {
    const result = this.db
      .prepare(
        `INSERT INTO items (id, session_id, kind, h, v, step, data, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
      )
      .run(item.id, session, item.kind, item.h, item.v, item.step, JSON.stringify(item.data), Date.now());
    return result.changes > 0;
  }

  /** Returns true when the item went from live to deleted. */
  removeItem(session: string, id: string): boolean {
    const result = this.db
      .prepare("UPDATE items SET deleted_at = ? WHERE id = ? AND session_id = ? AND deleted_at IS NULL")
      .run(Date.now(), id, session);
    return result.changes > 0;
  }

  /** Returns the item when it went from deleted to live. */
  restoreItem(session: string, id: string): Item | undefined {
    const result = this.db
      .prepare("UPDATE items SET deleted_at = NULL WHERE id = ? AND session_id = ? AND deleted_at IS NOT NULL")
      .run(id, session);
    if (result.changes === 0) return undefined;
    const row = this.db.prepare("SELECT id, kind, h, v, step, data FROM items WHERE id = ?").get(id) as ItemRow;
    return toItem(row);
  }

  /** Deletes the named items on a slide and returns the ids that really changed. */
  clearItems(session: string, h: number, v: number, ids: readonly string[]): string[] {
    const update = this.db.prepare(
      "UPDATE items SET deleted_at = ? WHERE id = ? AND session_id = ? AND h = ? AND v = ? AND deleted_at IS NULL",
    );
    const now = Date.now();
    return this.db.transaction(() => ids.filter((id) => update.run(now, id, session, h, v).changes > 0))();
  }

  // Questions

  questions(session: string): Question[] {
    const rows = this.db.prepare(`${QUESTION_SELECT} GROUP BY q.id ORDER BY q.rowid`).all(session) as QuestionRow[];
    return rows.map(toQuestion);
  }

  question(session: string, id: string): Question | undefined {
    const row = this.db.prepare(`${QUESTION_SELECT} AND q.id = ? GROUP BY q.id`).get(session, id) as QuestionRow | undefined;
    return row && toQuestion(row);
  }

  /** True for any id ever used, removed questions included. */
  questionExists(id: string): boolean {
    return this.db.prepare("SELECT 1 FROM questions WHERE id = ?").get(id) !== undefined;
  }

  /** Counts removed questions too, so removing spam doesn't make room for more of it. */
  questionCount(session: string): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM questions WHERE session_id = ?").get(session) as { n: number };
    return row.n;
  }

  /** Stores a new question, which starts with the asker's own vote. */
  addQuestion(session: string, id: string, text: string, h: number, v: number, voter: string): Question {
    this.db.transaction(() => {
      this.db
        .prepare("INSERT INTO questions (id, session_id, text, h, v, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(id, session, text, h, v, Date.now());
      this.db.prepare("INSERT INTO question_votes (question_id, voter) VALUES (?, ?)").run(id, voter);
    })();
    return this.question(session, id)!;
  }

  /** Returns the question when the vote really changed. */
  setVote(session: string, id: string, voter: string, on: boolean): Question | undefined {
    if (!this.question(session, id)) return undefined;
    const result = on
      ? this.db
          .prepare("INSERT INTO question_votes (question_id, voter) VALUES (?, ?) ON CONFLICT DO NOTHING")
          .run(id, voter)
      : this.db.prepare("DELETE FROM question_votes WHERE question_id = ? AND voter = ?").run(id, voter);
    return result.changes > 0 ? this.question(session, id) : undefined;
  }

  /** Returns the question when its state really changed. */
  setAnswered(session: string, id: string, answered: boolean): Question | undefined {
    const result = this.db
      .prepare(
        `UPDATE questions SET answered_at = ? WHERE id = ? AND session_id = ? AND removed_at IS NULL
         AND (answered_at IS NOT NULL) <> ?`,
      )
      .run(answered ? Date.now() : null, id, session, answered ? 1 : 0);
    return result.changes > 0 ? this.question(session, id) : undefined;
  }

  /** Returns true when the question went from visible to removed. */
  removeQuestion(session: string, id: string): boolean {
    const result = this.db
      .prepare("UPDATE questions SET removed_at = ? WHERE id = ? AND session_id = ? AND removed_at IS NULL")
      .run(Date.now(), id, session);
    return result.changes > 0;
  }
}
