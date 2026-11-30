import { CLOSE, PROTOCOL_VERSION, type ServerMessage } from "../shared/protocol.ts";
import { DEAD_AFTER_MS, PING_MS, RECONNECT_MAX_MS, RECONNECT_MIN_MS } from "./tuning.ts";

/** idle: the code shows no session now. The connection keeps checking back. */
export type ConnectionState = "connecting" | "connected" | "reconnecting" | "idle" | "over";

/** How often an idle page checks whether its code shows something again. */
const IDLE_RETRY_MS = 15_000;

export interface ConnectionOptions {
  slug: string;
  /** Presenter only: returns a fresh token, used once for one connect. */
  fetchToken?: () => Promise<string>;
  onMessage: (message: ServerMessage) => void;
  onState: (state: ConnectionState) => void;
}

export class Connection {
  private socket?: WebSocket;
  private attempts = 0;
  private lastSeen = 0;
  private retry?: ReturnType<typeof setTimeout>;
  private beat?: ReturnType<typeof setInterval>;
  private over = false;
  /** The session this page was loaded for. Another one means another deck. */
  private sessionId?: string;
  /** The code showed nothing when this page first asked, so the deck may be stale. */
  private idleFirst = false;
  private idleChecks = 0;
  /** True once this socket's snapshot is checked: nothing goes out before that. */
  private ready = false;

  constructor(private readonly options: ConnectionOptions) {
    window.addEventListener("online", () => this.retryNow());
  }

  start(): void {
    this.options.onState("connecting");
    void this.open();
  }

  /** Sends now if connected. Returns false otherwise, so callers can keep the message. */
  send(message: object): boolean {
    if (!this.ready || this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify({ v: PROTOCOL_VERSION, ...message }));
    return true;
  }

  private retryNow(): void {
    if (this.over || !this.retry) return;
    clearTimeout(this.retry);
    this.retry = undefined;
    void this.open();
  }

  private scheduleRetry(): void {
    if (this.over || this.retry) return;
    this.options.onState("reconnecting");
    const ceiling = Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * 2 ** this.attempts);
    this.attempts += 1;
    const delay = ceiling / 2 + (Math.random() * ceiling) / 2;
    this.retry = setTimeout(() => {
      this.retry = undefined;
      void this.open();
    }, delay);
  }

  private async open(): Promise<void> {
    let token: string | undefined;
    if (this.options.fetchToken) {
      try {
        token = await this.options.fetchToken();
      } catch {
        this.scheduleRetry();
        return;
      }
    }
    const scheme = location.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(`${scheme}//${location.host}/ws/${this.options.slug}`);
    this.socket = socket;
    this.ready = false;

    socket.onopen = () => {
      this.lastSeen = Date.now();
      if (token) socket.send(JSON.stringify({ v: PROTOCOL_VERSION, t: "auth", token }));
      this.beat = setInterval(() => this.heartbeat(socket), PING_MS);
    };
    socket.onmessage = (event) => {
      this.lastSeen = Date.now();
      const message = JSON.parse(event.data as string) as ServerMessage;
      if (message.t === "pong") return;
      if (message.t === "session.removed") this.end();
      if (message.t === "snapshot") {
        // Checked before anything is applied or resent: no ink or question
        // meant for the old session may reach the new one.
        const stale = this.sessionId ? message.session.id !== this.sessionId : this.idleFirst;
        if (stale) {
          this.over = true;
          socket.onclose = null;
          socket.close();
          location.reload();
          return;
        }
        this.sessionId = message.session.id;
        // A presenter's own snapshot comes after its auth: wait for that one.
        this.ready = !token || message.role === "presenter";
      }
      if (message.t === "snapshot" && (!token || message.role === "presenter")) {
        this.attempts = 0;
        this.idleChecks = 0;
        this.options.onState("connected");
      }
      this.options.onMessage(message);
    };
    socket.onclose = (event) => {
      clearInterval(this.beat);
      if (this.socket !== socket) return;
      this.socket = undefined;
      if (event.code === CLOSE.noSession || event.code === CLOSE.removed) this.end();
      else if (event.code === CLOSE.idle) this.waitForSession();
      else this.scheduleRetry();
    };
  }

  /** The first check is quick, because a switch to another session is usually done by then. */
  private waitForSession(): void {
    if (this.over || this.retry) return;
    if (!this.sessionId) this.idleFirst = true;
    this.options.onState("idle");
    const delay = this.idleChecks === 0 ? 1000 : IDLE_RETRY_MS;
    this.idleChecks += 1;
    this.retry = setTimeout(() => {
      this.retry = undefined;
      void this.open();
    }, delay);
  }

  private heartbeat(socket: WebSocket): void {
    if (Date.now() - this.lastSeen > DEAD_AFTER_MS) {
      socket.close();
      return;
    }
    this.send({ t: "ping" });
  }

  private end(): void {
    if (this.over) return;
    this.over = true;
    this.options.onState("over");
    this.options.onMessage({ v: PROTOCOL_VERSION, t: "session.removed" });
  }
}
