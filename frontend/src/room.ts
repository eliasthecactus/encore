/**
 * Rooms: the stage (host) and the people who joined it with the code.
 * REST calls carry the room's bearer token; live updates and remote commands go over one WebSocket.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, req, session, type BackgroundMode, type Member, type Role, type RoomInfo, type RoomSession } from "./api";

/** What the stage publishes for the remotes. */
export interface StageState {
  song: { id: string; title: string; artist: string; cover: string } | null;
  singer: string;
  playing: boolean;
  blocked: boolean;
  loading: boolean;
  pos: number;
  duration: number;
  vocals: number;
  volume: number;
  bg: BackgroundMode;
  bgAvailable: BackgroundMode[];
  countdown: number | null;
  nextUp: { title: string; singer: string } | null;
}

export type Command =
  | { action: "toggle" | "play" | "pause" | "next" | "restart" }
  | { action: "seek" | "skip" | "vocals" | "volume"; value: number }
  | { action: "background"; value: BackgroundMode };

/** GET /api/room: host and admins get the full RoomInfo, members only id and name. */
export interface RoomView {
  room: RoomInfo | { id: string; name: string };
  member: Member;
  state: Partial<StageState>;
  host_online: boolean;
}

export function isFull(r: RoomView["room"] | null | undefined): r is RoomInfo {
  return !!r && "code" in r;
}

export function isAdminRole(role: Role | undefined): boolean {
  return role === "host" || role === "admin";
}

export function formatCode(code: string): string {
  const d = code.replace(/\D/g, "").slice(0, 6);
  return d.length > 3 ? `${d.slice(0, 3)} ${d.slice(3)}` : d;
}

export function joinUrl(): string {
  return `${location.origin}/join`;
}

/** The code inside a scanned QR code: a join link (".../join#123456") or the bare digits. */
export function codeFromScan(text: string): string | null {
  const t = text.trim();
  let candidate = t;
  try {
    const u = new URL(t);
    if (u.origin !== location.origin && !/\/join\/?$/.test(u.pathname)) return null;
    candidate = u.hash || u.search || u.pathname;
  } catch {
    /* not a URL */
  }
  const digits = candidate.replace(/\D/g, "");
  return digits.length === 6 ? digits : null;
}

// ---- REST ------------------------------------------------------------------------

interface Joined {
  token: string;
  member: Member;
  room: { id: string; name: string } | RoomInfo;
}

export const roomApi = {
  create: (name: string, password: string) => req<Joined>("POST", "/api/rooms", { name, password }, "admin"),
  join: (code: string, name: string) => req<Joined>("POST", "/api/rooms/join", { code, name }, null),
  get: () => req<RoomView>("GET", "/api/room"),
  rename: (name: string) => req<RoomView>("PATCH", "/api/room", { name }),
  newCode: () => req<RoomView>("POST", "/api/room/code"),
  end: () => req("DELETE", "/api/room"),
  leave: () => req("POST", "/api/room/leave"),
  setRole: (id: string, role: Role) => req<RoomView>("PUT", `/api/room/members/${id}`, { role }),
  kick: (id: string) => req<RoomView>("DELETE", `/api/room/members/${id}`),
};

/** Remember the room this browser is in now. */
export function enterRoom(j: Joined): RoomSession {
  const s: RoomSession = { token: j.token, roomId: j.room.id, memberId: j.member.id, name: j.member.name, role: j.member.role };
  session.setRoom(s);
  return s;
}

// ---- WebSocket -------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type RoomMessage = { type: string; [k: string]: any };

/** Keeps one authenticated socket open, reconnecting with backoff until closed or the room ends. */
export class RoomSocket {
  private ws: WebSocket | null = null;
  private retry = 0;
  private timer = 0;
  private pinger = 0;
  private closed = false;
  connected = false;

  constructor(
    private token: string,
    private onMessage: (m: RoomMessage) => void,
    private onConnection: (connected: boolean) => void = () => {},
  ) {
    this.open();
  }

  private open(): void {
    if (this.closed) return;
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${proto}//${location.host}/api/room/ws`);
    this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify({ type: "hello", token: this.token }));
    ws.onmessage = (e) => {
      let m: RoomMessage;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      if (m.type === "welcome") {
        this.retry = 0;
        this.setConnected(true);
      }
      if (m.type === "ended") this.closed = true; // no point reconnecting
      this.onMessage(m);
    };
    ws.onclose = () => {
      this.setConnected(false);
      window.clearInterval(this.pinger);
      if (this.closed) return;
      const delay = Math.min(15000, 600 * 2 ** this.retry++);
      this.timer = window.setTimeout(() => this.open(), delay);
    };
    // Keeps proxies from dropping a quiet connection, and the room from expiring while open.
    this.pinger = window.setInterval(() => this.send({ type: "ping" }), 25000);
  }

  private setConnected(v: boolean): void {
    if (this.connected === v) return;
    this.connected = v;
    this.onConnection(v);
  }

  /** Reconnect right away (e.g. when the phone wakes up). */
  nudge(): void {
    if (this.closed || this.ws?.readyState === WebSocket.OPEN || this.ws?.readyState === WebSocket.CONNECTING) return;
    window.clearTimeout(this.timer);
    this.retry = 0;
    this.open();
  }

  send(m: RoomMessage): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN || !this.connected) return false;
    this.ws.send(JSON.stringify(m));
    return true;
  }

  close(): void {
    this.closed = true;
    window.clearTimeout(this.timer);
    window.clearInterval(this.pinger);
    this.ws?.close();
  }
}

// ---- host side -------------------------------------------------------------------

export interface HostRoom {
  info: RoomInfo | null;
  connected: boolean;
  error: unknown;
  rename: (name: string) => Promise<void>;
  newCode: () => Promise<void>;
  end: () => Promise<void>;
  kick: (id: string) => Promise<void>;
  setRole: (id: string, role: Role) => Promise<void>;
  /** The stage sends its state here; only what changed goes out. */
  publish: (s: StageState) => void;
  /** The stage registers the handler for remote commands. */
  setHandler: (fn: ((c: Command & { by: string }) => void) | null) => void;
}

/**
 * The host's connection to its room. onQueue/onSettings: the queue or the stage settings changed.
 * onEnded: the room is gone (ended, expired, or this screen is no longer its host).
 */
export function useHostRoom(
  token: string,
  online: boolean,
  handlers: { onQueue: () => void; onSettings: () => void; onEnded: (reason: string) => void },
): HostRoom {
  const [info, setInfo] = useState<RoomInfo | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const socket = useRef<RoomSocket | null>(null);
  const handler = useRef<((c: Command & { by: string }) => void) | null>(null);
  const lastState = useRef("");
  const on = useRef(handlers);
  on.current = handlers;

  const load = useCallback(async () => {
    try {
      const v = await roomApi.get();
      if (isFull(v.room)) setInfo(v.room);
    } catch (e) {
      if ((e as ApiError).status === 401) on.current.onEnded("unauthorized");
    }
  }, []);

  useEffect(() => {
    if (online) void load();
  }, [load, online]);

  useEffect(() => {
    if (!online) return;
    const s = new RoomSocket(
      token,
      (m) => {
        if (m.type === "welcome" || m.type === "room") {
          lastState.current = ""; // resend the stage state once after reconnects
          void load();
        } else if (m.type === "members") setInfo((i) => (i ? { ...i, members: m.members } : i));
        else if (m.type === "queue") on.current.onQueue();
        else if (m.type === "settings") on.current.onSettings();
        else if (m.type === "cmd") handler.current?.(m as unknown as Command & { by: string });
        else if (m.type === "ended") on.current.onEnded(m.reason);
      },
      setConnected,
    );
    socket.current = s;
    const wake = () => document.visibilityState === "visible" && s.nudge();
    document.addEventListener("visibilitychange", wake);
    return () => {
      document.removeEventListener("visibilitychange", wake);
      s.close();
      socket.current = null;
      setConnected(false);
    };
  }, [token, online, load]);

  const run = useCallback(async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      if ((e as ApiError).status === 401) on.current.onEnded("unauthorized");
      else setError(e);
    }
  }, []);

  const apply = (v: RoomView) => isFull(v.room) && setInfo(v.room);
  const rename = useCallback((name: string) => run(async () => apply(await roomApi.rename(name))), [run]);
  const newCode = useCallback(() => run(async () => apply(await roomApi.newCode())), [run]);
  const kick = useCallback((id: string) => run(async () => apply(await roomApi.kick(id))), [run]);
  const setRole = useCallback((id: string, role: Role) => run(async () => apply(await roomApi.setRole(id, role))), [run]);
  const end = useCallback(() => run(async () => {
    await roomApi.end();
    on.current.onEnded("ended");
  }), [run]);

  const publish = useCallback((s: StageState) => {
    const json = JSON.stringify(s);
    if (json === lastState.current) return;
    if (socket.current?.send({ type: "state", state: s })) lastState.current = json;
  }, []);

  const setHandler = useCallback((fn: ((c: Command & { by: string }) => void) | null) => {
    handler.current = fn;
  }, []);

  return { info, connected, error, rename, newCode, end, kick, setRole, publish, setHandler };
}
