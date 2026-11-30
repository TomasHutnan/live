import { randomUUID } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import multipart from "@fastify/multipart";
import websocket from "@fastify/websocket";
import type Database from "better-sqlite3";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import QRCode from "qrcode";
import { isValidSlug, RESERVED_SLUGS } from "../shared/slug.ts";
import { type Asset, etagMatches, loadAssets } from "./assets.ts";
import { BasicAuth } from "./auth.ts";
import { type Config, decksDir } from "./config.ts";
import { DeckFiles, MAX_UPLOAD_BYTES, UploadError } from "./decks.ts";
import { annotatedDeck } from "./inject.ts";
import { allowsUnsafeRequest, originMatches } from "./origin.ts";
import { dashboardPage, homeLanguage, homePage, idleControlsPage, notFoundPage, waitingPage } from "./pages.ts";
import { Rooms } from "./rooms.ts";
import { type Deck, type Session, Store } from "./store.ts";

const HTML = "text/html; charset=utf-8";
const MAX_MESSAGE_BYTES = 4 * 1024 * 1024;

export async function buildApp(config: Config, db: Database.Database): Promise<FastifyInstance> {
  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL ?? "info" },
    trustProxy: config.trustProxy,
  });
  const auth = new BasicAuth(config.adminUser, config.adminPasswordHash);
  const store = new Store(db);
  const files = new DeckFiles(decksDir(config), store);
  const assets = loadAssets();
  const rooms = new Rooms(store);
  const guarded = { preHandler: auth.guard };

  await app.register(multipart, { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });
  await app.register(websocket, { options: { maxPayload: MAX_MESSAGE_BYTES } });

  const heartbeat = setInterval(() => rooms.heartbeat(), config.heartbeatMs);
  app.addHook("onClose", async () => clearInterval(heartbeat));

  app.addHook("onRequest", async (request, reply) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Content-Security-Policy", "frame-ancestors 'self'");
    if (request.method === "GET" || request.method === "HEAD") return;
    if (!allowsUnsafeRequest(request.headers.origin, request.host, config)) {
      await reply.code(403).type("text/plain; charset=utf-8").send("Cross-site request refused.\n");
    }
  });

  const siteOrigin = (request: FastifyRequest) => config.publicOrigin || `${request.protocol}://${request.host}`;

  const qrSvg = (request: FastifyRequest, slug: string) =>
    QRCode.toString(`${siteOrigin(request)}/${slug}`, { type: "svg", margin: 1 });

  function notFound(reply: FastifyReply) {
    return reply.code(404).type(HTML).send(notFoundPage());
  }

  function sendDeck(request: FastifyRequest, reply: FastifyReply, deck: Deck, cache: string) {
    const etag = `"${deck.hash}"`;
    reply.header("ETag", etag).header("Cache-Control", cache);
    if (etagMatches(request.headers["if-none-match"], etag)) return reply.code(304).send();
    return reply.type(HTML).send(createReadStream(files.servedPath(deck)));
  }

  /**
   * Looks up what a code shows now, or answers 404. A code that shows nothing
   * gets `idle` instead, when the route has something better to say.
   */
  async function withSession(
    request: FastifyRequest,
    reply: FastifyReply,
    run: (session: Session, deck: Deck) => unknown,
    idle?: (code: string) => unknown,
  ) {
    const { slug } = request.params as { slug: string };
    const session = store.activeSession(slug);
    const deck = session && store.deck(session.deckId);
    if (session && deck) return run(session, deck);
    if (idle && !session && store.code(slug)) return idle(slug);
    return notFound(reply);
  }

  function exportSession(reply: FastifyReply, session: Session, deck: Deck) {
    const runtime = assets.get("export-runtime.js");
    if (!runtime) throw new Error("export runtime is missing from the build");
    const html = readFileSync(files.originalPath(deck), "utf8");
    const body = annotatedDeck(html, { items: store.liveItems(session.id) }, runtime.body.toString("utf8"));
    const date = new Date().toISOString().slice(0, 10);
    return reply
      .type(HTML)
      .header("Cache-Control", "no-store")
      .header("Content-Disposition", `attachment; filename="${session.code}-${date}-annotated.html"`)
      .send(body);
  }

  /** Checks a code slug, or answers 400 with the reason. */
  function slugError(slug: unknown): string | undefined {
    if (typeof slug === "string" && isValidSlug(slug)) return undefined;
    return typeof slug === "string" && RESERVED_SLUGS.has(slug)
      ? `"${slug}" is a reserved word.`
      : "A code is 2-41 lower-case letters, digits or hyphens, and starts with a letter or digit.";
  }

  const cleanTitle = (title: unknown) => (typeof title === "string" ? title.trim().slice(0, 200) : "");
  const bodyOf = (request: FastifyRequest) => (request.body ?? {}) as Record<string, unknown>;

  function sendAsset(request: FastifyRequest, reply: FastifyReply, asset: Asset) {
    reply.header("ETag", asset.etag).header("Cache-Control", "no-cache");
    if (etagMatches(request.headers["if-none-match"], asset.etag)) return reply.code(304).send();
    return reply.type(asset.type).send(asset.body);
  }

  app.get("/healthz", async () => {
    db.prepare("SELECT 1").get();
    return { ok: true };
  });

  app.get("/assets/:name", async (request, reply) => {
    const asset = assets.get((request.params as { name: string }).name);
    return asset ? sendAsset(request, reply, asset) : notFound(reply);
  });

  // Public homepage. Its form sends the session code back here as ?code=, so it
  // works without JavaScript; a known code goes on to the viewer.
  app.get("/", async (request, reply) => {
    const lang = homeLanguage(request.headers["accept-language"]);
    reply.header("Vary", "Accept-Language");
    const raw = (request.query as { code?: unknown }).code;
    if (typeof raw !== "string") {
      return reply.type(HTML).header("Cache-Control", "no-cache").send(homePage({ lang, aboutUrl: config.aboutUrl }));
    }
    const code = raw.trim().replace(/^\/+|\/+$/g, "").toLowerCase();
    if (isValidSlug(code) && store.code(code)) return reply.redirect(`/${code}`);
    return reply
      .code(404)
      .type(HTML)
      .header("Cache-Control", "no-store")
      .send(homePage({ lang, aboutUrl: config.aboutUrl, missing: raw.trim().slice(0, 60) }));
  });

  app.get("/dashboard", guarded, async (_request, reply) =>
    reply.type(HTML).header("Cache-Control", "no-store").send(dashboardPage()),
  );

  // Dashboard API

  app.get("/api/state", guarded, async (request, reply) => {
    const origin = siteOrigin(request);
    const decks = store.decks();
    const titles = new Map(decks.map((d) => [d.id, d.title]));
    const sessionRow = (s: Session) => ({
      id: s.id,
      title: s.title,
      deckId: s.deckId,
      deckTitle: titles.get(s.deckId) ?? "",
      active: s.active,
      createdAt: s.createdAt,
      items: store.itemCount(s.id),
      questions: store.questions(s.id).length,
      ...rooms.counts(s.id),
    });
    return reply.header("Cache-Control", "no-store").send({
      origin,
      codes: store.codes().map((c) => ({ id: c.id, slug: c.slug, sessions: store.sessionsForCode(c.id).map(sessionRow) })),
      decks: decks.map((d) => ({
        id: d.id,
        title: d.title,
        filename: d.filename,
        size: d.size,
        uploadedAt: d.uploadedAt,
        sessions: store.sessionsForDeck(d.id).map((s) => ({ id: s.id, code: s.code, title: s.title, items: store.itemCount(s.id) })),
      })),
    });
  });

  app.post("/api/decks", guarded, async (request, reply) => {
    if (!request.isMultipart()) {
      return reply.code(400).send({ error: "Send the deck as multipart/form-data, in a field called file." });
    }
    let bytes: Buffer;
    let filename: string;
    try {
      const part = await request.file();
      if (!part) return reply.code(400).send({ error: "No file in the upload." });
      bytes = await part.toBuffer();
      filename = part.filename || "deck.html";
    } catch (error) {
      if ((error as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE") {
        return reply.code(413).send({ error: "The deck is larger than the 50 MB limit." });
      }
      throw error;
    }
    try {
      const result = await files.ingest(bytes, filename);
      return reply.code(result.existing ? 200 : 201).send(result);
    } catch (error) {
      if (error instanceof UploadError) return reply.code(422).send({ error: error.message });
      throw error;
    }
  });

  app.patch("/api/decks/:id", guarded, async (request, reply) => {
    const deck = store.deck((request.params as { id: string }).id);
    if (!deck) return reply.code(404).send({ error: "No such deck." });
    const title = cleanTitle(bodyOf(request).title);
    if (!title) return reply.code(400).send({ error: "A deck needs a title." });
    store.renameDeck(deck.id, title);
    return reply.code(204).send();
  });

  // Takes every session on the deck with it. With any, the owner types "delete".
  app.delete("/api/decks/:id", guarded, async (request, reply) => {
    const deck = store.deck((request.params as { id: string }).id);
    if (!deck) return reply.code(404).send({ error: "No such deck." });
    const sessions = store.sessionsForDeck(deck.id);
    if (sessions.length > 0 && bodyOf(request).confirm !== "delete") {
      return reply.code(400).send({ error: "This deck has sessions. Type delete to confirm." });
    }
    files.remove(deck);
    for (const session of sessions) rooms.removed(session.id);
    return reply.code(204).send();
  });

  // Codes

  app.post("/api/codes", guarded, async (request, reply) => {
    const { slug } = bodyOf(request);
    const error = slugError(slug);
    if (error) return reply.code(400).send({ error });
    if (store.code(slug as string)) return reply.code(409).send({ error: `The code ${slug} already exists.` });
    return reply.code(201).send(store.insertCode(slug as string));
  });

  // The old address stops working at once, so its audience is sent back to it.
  app.patch("/api/codes/:id", guarded, async (request, reply) => {
    const code = store.codeById(Number((request.params as { id: string }).id));
    if (!code) return reply.code(404).send({ error: "No such code." });
    const { slug } = bodyOf(request);
    const error = slugError(slug);
    if (error) return reply.code(400).send({ error });
    if (slug === code.slug) return reply.code(204).send();
    if (store.code(slug as string)) return reply.code(409).send({ error: `The code ${slug} already exists.` });
    const active = store.activeSession(code.slug);
    store.renameCode(code.id, slug as string);
    if (active) rooms.ended(active.id);
    return reply.code(204).send();
  });

  app.delete("/api/codes/:id", guarded, async (request, reply) => {
    const code = store.codeById(Number((request.params as { id: string }).id));
    if (!code) return reply.code(404).send({ error: "No such code." });
    if (bodyOf(request).confirm !== code.slug) return reply.code(400).send({ error: "Type the code to confirm." });
    const sessions = store.sessionsForCode(code.id);
    store.deleteCode(code.id);
    for (const session of sessions) rooms.removed(session.id);
    return reply.code(204).send();
  });

  // Sessions. The code is made on the way if it's new. A new session is active
  // unless told otherwise, and replaces what the code showed.

  app.post("/api/sessions", guarded, async (request, reply) => {
    const body = bodyOf(request);
    const slug = body.code ?? body.slug;
    const error = slugError(slug);
    if (error) return reply.code(400).send({ error });
    const deck = typeof body.deckId === "string" ? store.deck(body.deckId) : undefined;
    if (!deck) return reply.code(400).send({ error: "Choose a deck." });
    const code = store.code(slug as string) ?? store.insertCode(slug as string);
    const active = body.active !== false;
    const replaced = active ? store.activeSession(code.slug) : undefined;
    const id = randomUUID();
    store.insertSession({ id, codeId: code.id, deckId: deck.id, title: cleanTitle(body.title) || deck.title, active });
    if (replaced) rooms.ended(replaced.id);
    return reply.code(201).send({ id, code: code.slug });
  });

  app.patch("/api/sessions/:id", guarded, async (request, reply) => {
    const session = store.session((request.params as { id: string }).id);
    if (!session) return reply.code(404).send({ error: "No such session." });
    const body = bodyOf(request);
    if (body.title !== undefined) {
      const title = cleanTitle(body.title);
      if (!title) return reply.code(400).send({ error: "A session needs a title." });
      store.renameSession(session.id, title);
    }
    if (typeof body.active === "boolean" && body.active !== session.active) {
      // Whoever watched the session that stops showing goes back to the code.
      const replaced = store.setActive(session.id, body.active);
      if (!body.active) rooms.ended(session.id);
      else if (replaced) rooms.ended(replaced);
    }
    return reply.code(204).send();
  });

  app.delete("/api/sessions/:id", guarded, async (request, reply) => {
    const session = store.session((request.params as { id: string }).id);
    if (!session) return reply.code(404).send({ error: "No such session." });
    if (bodyOf(request).confirm !== session.code) return reply.code(400).send({ error: "Type the code to confirm." });
    store.deleteSession(session.id);
    rooms.removed(session.id);
    return reply.code(204).send();
  });

  app.get("/api/sessions/:id/export", guarded, async (request, reply) => {
    const session = store.session((request.params as { id: string }).id);
    const deck = session && store.deck(session.deckId);
    if (!session || !deck) return notFound(reply);
    return exportSession(reply, session, deck);
  });

  // Controls

  app.get("/controls/:slug", guarded, async (request, reply) =>
    withSession(
      request,
      reply,
      (_s, deck) => sendDeck(request, reply, deck, "private, no-cache"),
      (code) => reply.code(404).type(HTML).header("Cache-Control", "no-store").send(idleControlsPage(code)),
    ),
  );

  app.get("/controls/:slug/next", guarded, async (request, reply) =>
    withSession(request, reply, (_s, deck) => sendDeck(request, reply, deck, "private, no-cache")),
  );

  app.post("/controls/:slug/token", guarded, async (request, reply) => {
    const { slug } = request.params as { slug: string };
    if (!store.code(slug)) return reply.code(404).send({ error: "No such code." });
    return reply.header("Cache-Control", "no-store").send({ token: rooms.issueToken(slug) });
  });

  // Realtime. The Origin check runs before the upgrade. Roles come from tokens.

  app.get(
    "/ws/:slug",
    {
      websocket: true,
      preValidation: async (request, reply) => {
        const { origin } = request.headers;
        if (!origin || !originMatches(origin, request.host, config)) {
          await reply.code(403).send("Origin refused.\n");
        }
      },
    },
    (socket, request) => {
      const peer = rooms.join((request.params as { slug: string }).slug, socket);
      if (!peer) return;
      socket.on("message", (data) => {
        peer.alive = true;
        rooms.receive(peer, data.toString());
      });
      socket.on("pong", () => {
        peer.alive = true;
      });
      socket.on("close", () => rooms.leave(peer));
      socket.on("error", () => socket.terminate());
    },
  );

  app.get("/controls/:slug/export", guarded, async (request, reply) =>
    withSession(request, reply, (session, deck) => exportSession(reply, session, deck)),
  );

  // Viewer. Fixed routes above win over this one.

  // A code that shows nothing now gets a page that waits for it.
  app.get("/:slug", async (request, reply) =>
    withSession(
      request,
      reply,
      (_s, deck) => sendDeck(request, reply, deck, "public, no-cache"),
      (code) =>
        reply
          .type(HTML)
          .header("Cache-Control", "no-store")
          .header("Vary", "Accept-Language")
          .send(waitingPage(homeLanguage(request.headers["accept-language"]), code)),
    ),
  );

  // Public, like the viewer page: a projected viewer tab has no credentials, and
  // the code only holds the viewer link.
  app.get("/:slug/qr.svg", async (request, reply) => {
    const { slug } = request.params as { slug: string };
    if (!store.code(slug)) return notFound(reply);
    return reply.type("image/svg+xml").header("Cache-Control", "public, max-age=3600").send(await qrSvg(request, slug));
  });

  app.setNotFoundHandler((_request, reply) => notFound(reply));

  return app;
}
