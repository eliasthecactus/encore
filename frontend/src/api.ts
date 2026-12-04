import { t, type Key } from "./i18n";
import { noteResponse } from "./offline";

export type Status = "queued" | "downloading" | "separating" | "finishing" | "ready" | "error";

export interface SearchResult {
  id: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  thumbnail: string;
  thumb: string; // proxied, for display
  status: Status | null;
}

export interface Song {
  id: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  thumbnail: string;
  cover: string;
  status: Status;
  stage: string;
  progress: number;
  error: string;
  model: string;
  lyrics_synced: number;
  lyrics_source: string;
  has_video: number;
  has_cover: number;
  play_count: number;
  last_played_at: number | null;
  created_at: number;
  stems?: { instrumental: string; vocals: string };
  video?: string | null;
}

export interface LyricLine {
  t: number | null;
  end: number | null;
  text: string;
  words: { t: number; end?: number; text: string }[]; // end: from word timing on the vocal stem
}

export interface SongDetail extends Song {
  lyrics: LyricLine[];
  lyrics_raw: string;
  lyrics_raw_synced: number;
  lyrics_offset: number;
  lyrics_timing: { mode: "synced" | "plain"; aligned: number; total: number; offset: number } | null;
  video_id: string;
}

export interface QueueEntry {
  id: number;
  song_id: string;
  singer: string;
  title: string;
  artist: string;
  cover: string;
  status: Status;
  stage: string;
  progress: number;
  duration: number;
  guest?: string | null; // who added it (not the host)
  mine?: boolean; // added from this device
}

export interface Member {
  id: string;
  name: string;
  role: Role;
  joined_at: number;
  online: boolean;
}

/** What host and admins see of their room. */
export interface RoomInfo {
  id: string;
  name: string;
  code: string;
  created_at: number;
  last_active: number;
  expires_at: number;
  host_online: boolean;
  members: Member[];
  settings: Partial<Settings>;
  join_locked_for: number;
}

export interface AdminRoom extends RoomInfo {
  queue_length: number;
  now_playing: { title: string; artist: string; singer: string; playing: boolean } | null;
}

export interface AdminRoomDetail extends AdminRoom {
  queue: QueueEntry[];
}

export interface StatusInfo {
  version: string;
  configured: boolean;
  env_password: boolean;
  room_creation: RoomCreation;
}

export type RoomCreation = "open" | "password" | "off";

export type BackgroundMode = "aurora" | "visualizer" | "cover" | "video" | "custom";

export interface Settings {
  model: string;
  device: string;
  stem_format: "aac" | "mp3";
  stem_bitrate: number;
  mono_vocals: boolean;
  download_video: boolean;
  video_max_height: number;
  default_vocals: number;
  default_background: BackgroundMode;
  custom_background: string;
  lyrics_sources: string[];
  lyrics_font_scale: number;
  align_lyrics: boolean;
  auto_advance: boolean;
  countdown_seconds: number;
  preload_next: boolean;
  ytmusic_language: string;
  concurrent_jobs: number;
  room_creation: RoomCreation;
}

export interface ConfigResponse {
  settings: Settings;
  overrides: Partial<Settings>;
  room_keys: (keyof Settings)[];
  models: Record<string, string>;
  backgrounds: BackgroundMode[];
}

export interface AdminConfig {
  settings: Settings;
  models: Record<string, string>;
  backgrounds: BackgroundMode[];
  room_password: boolean;
  room_keys: (keyof Settings)[];
}

export interface Background {
  name: string;
  url: string;
  kind: "image" | "video";
}

export interface SystemInfo {
  version: string;
  yt_dlp: string;
  device: string;
  library_bytes: number;
  disk_free_bytes: number;
  cookies: boolean;
  processing: string | null;
  env_password: boolean;
}

// ---- tokens ------------------------------------------------------------------------

const ROOM_KEY = "encore.room";
const ADMIN_KEY = "encore.admin";

/** What this browser keeps of its room: the bearer token and who it is there. */
export interface RoomSession {
  token: string;
  roomId: string;
  memberId: string;
  name: string;
  role: Role;
}

export type Role = "host" | "admin" | "member";

function read<T>(key: string): T | null {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, v: unknown): void {
  try {
    if (v === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* private mode */
  }
}

export const session = {
  room: () => read<RoomSession>(ROOM_KEY),
  setRoom: (s: RoomSession | null) => write(ROOM_KEY, s),
  admin: () => read<string>(ADMIN_KEY),
  setAdmin: (t: string | null) => write(ADMIN_KEY, t),
};

export const stored = read;
export const store = write;

// ---- requests ------------------------------------------------------------------------

/** An error from Encore. `code` is translated in the UI (i18n "error.<code>"), `extra` fills it in. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code = "",
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** token: "room" (default) sends this browser's room token, "admin" the admin session, null nothing. */
export async function req<T>(method: string, path: string, body?: unknown, token: "room" | "admin" | null = "room"): Promise<T> {
  const headers: Record<string, string> = {};
  const bearer = token === "room" ? session.room()?.token : token === "admin" ? session.admin() : null;
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const init: RequestInit = { method, headers };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    headers["content-type"] = "application/json";
  }
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    noteResponse(null);
    throw new ApiError("Encore is not reachable right now", 0, "unreachable");
  }
  noteResponse(res);
  if (!res.ok) {
    let msg = res.statusText;
    let code = res.headers.get("x-encore-offline") === "1" ? "unreachable" : "";
    let extra: Record<string, unknown> = {};
    try {
      const j = await res.json();
      const d = j.detail;
      if (typeof d === "string") msg = d;
      else if (d && typeof d === "object" && !Array.isArray(d)) {
        const { code: c, message, ...rest } = d as Record<string, unknown>;
        msg = String(message ?? msg);
        code = String(c ?? code);
        extra = rest;
      } else if (d) msg = JSON.stringify(d);
    } catch {
      /* keep status text */
    }
    throw new ApiError(msg, res.status, code, extra);
  }
  return res.json() as Promise<T>;
}

export const api = {
  status: () => req<StatusInfo>("GET", "/api/status", undefined, null),
  search: (q: string, as: "room" | "admin" = "room") => req<SearchResult[]>("GET", `/api/search?q=${encodeURIComponent(q)}`, undefined, as),
  songs: (as: "room" | "admin" = "room") => req<Song[]>("GET", "/api/songs", undefined, as),
  song: (id: string, as: "room" | "admin" = "room") => req<SongDetail>("GET", `/api/songs/${id}`, undefined, as),
  add: (s: Partial<SearchResult> & { url?: string; singer?: string }, as: "room" | "admin" = "room") =>
    req<Song>("POST", "/api/songs", s, as),
  played: (id: string) => req("POST", `/api/songs/${id}/played`),
  /** A failed song is prepared again; anyone in a room may do this. */
  retry: (id: string, as: "room" | "admin" = "room") => req<Song>("POST", `/api/songs/${id}/retry`, undefined, as),
  backgrounds: (as: "room" | "admin" = "room") => req<Background[]>("GET", "/api/backgrounds", undefined, as),
  // the room's queue
  queue: () => req<QueueEntry[]>("GET", "/api/room/queue"),
  enqueue: (song: Partial<SearchResult> & { id: string }, singer: string) =>
    req<{ id: number; song: Song }>("POST", "/api/room/queue", { ...song, singer }),
  dequeue: (id: number) => req("DELETE", `/api/room/queue/${id}`),
  reorder: (ids: number[]) => req("PUT", "/api/room/queue/order", { ids }),
  clearQueue: () => req("DELETE", "/api/room/queue"),
  roomConfig: () => req<ConfigResponse>("GET", "/api/room/config"),
  saveRoomSettings: (p: Partial<Record<keyof Settings, unknown>>) => req<ConfigResponse>("PUT", "/api/room/settings", p),
};

/** Library management, settings and rooms, for /admin. */
export const adminApi = {
  setup: (password: string) => req<{ token: string }>("POST", "/api/admin/setup", { password }, null),
  login: (password: string) => req<{ token: string }>("POST", "/api/admin/login", { password }, null),
  check: () => req<{ ok: boolean; env_password: boolean }>("GET", "/api/admin/check", undefined, "admin"),
  changePassword: (current: string, password: string) =>
    req<{ token: string }>("PUT", "/api/admin/password", { current, password }, "admin"),
  config: () => req<AdminConfig>("GET", "/api/admin/config", undefined, "admin"),
  saveConfig: (p: Partial<Settings>) => req<AdminConfig>("PUT", "/api/admin/config", p, "admin"),
  roomPassword: (password: string | null) => req<AdminConfig>("PUT", "/api/admin/room-password", { password }, "admin"),
  system: () => req<SystemInfo>("GET", "/api/admin/system", undefined, "admin"),
  patch: (id: string, p: { lyrics_offset?: number; title?: string; artist?: string }) =>
    req<SongDetail>("PATCH", `/api/songs/${id}`, p, "admin"),
  remove: (id: string) => req("DELETE", `/api/songs/${id}`, undefined, "admin"),
  reprocess: (id: string, model?: string, redownload = false) =>
    req<Song>("POST", `/api/songs/${id}/reprocess`, { model, redownload }, "admin"),
  setLyrics: (id: string, text: string) => req<SongDetail>("PUT", `/api/songs/${id}/lyrics`, { text }, "admin"),
  refetchLyrics: (id: string) => req<SongDetail>("POST", `/api/songs/${id}/lyrics/refetch`, undefined, "admin"),
  alignLyrics: (id: string) => req<Song>("POST", `/api/songs/${id}/lyrics/align`, undefined, "admin"),
  alignAll: () => req<{ queued: number }>("POST", "/api/lyrics/align", undefined, "admin"),
  uploadBackground: (f: File) => {
    const fd = new FormData();
    fd.append("file", f);
    return req<{ name: string; url: string }>("POST", "/api/backgrounds", fd, "admin");
  },
  deleteBackground: (name: string) => req("DELETE", `/api/backgrounds/${encodeURIComponent(name)}`, undefined, "admin"),
  rooms: () => req<AdminRoom[]>("GET", "/api/admin/rooms", undefined, "admin"),
  room: (id: string) => req<AdminRoomDetail>("GET", `/api/admin/rooms/${id}`, undefined, "admin"),
  renameRoom: (id: string, name: string) => req<AdminRoomDetail>("PATCH", `/api/admin/rooms/${id}`, { name }, "admin"),
  newCode: (id: string) => req<AdminRoomDetail>("POST", `/api/admin/rooms/${id}/code`, undefined, "admin"),
  endRoom: (id: string) => req("DELETE", `/api/admin/rooms/${id}`, undefined, "admin"),
  setRole: (id: string, member: string, role: Role) =>
    req<AdminRoomDetail>("PUT", `/api/admin/rooms/${id}/members/${member}`, { role }, "admin"),
  kick: (id: string, member: string) => req<AdminRoomDetail>("DELETE", `/api/admin/rooms/${id}/members/${member}`, undefined, "admin"),
  clearQueue: (id: string) => req<AdminRoomDetail>("DELETE", `/api/admin/rooms/${id}/queue`, undefined, "admin"),
  dequeue: (id: string, entry: number) => req<AdminRoomDetail>("DELETE", `/api/admin/rooms/${id}/queue/${entry}`, undefined, "admin"),
  takeOver: (id: string) => req<{ token: string; member: Member; room: RoomInfo }>("POST", `/api/admin/rooms/${id}/host`, undefined, "admin"),
};

export function fmtTime(s: number): string {
  if (!isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${sec.toString().padStart(2, "0")}`;
}

export function fmtBytes(n: number): string {
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
}

export function stageLabel(stage: string): string {
  const keys: Record<string, Key> = {
    download: "proc.download", model: "proc.model", separate: "proc.separate", lyrics: "proc.lyrics",
    align: "proc.align", video: "proc.video",
  };
  return t(keys[stage] ?? "proc.working");
}

export function statusLabel(s: Pick<Song, "status" | "stage" | "progress">): string {
  if (s.status === "ready") return t("status.ready");
  if (s.status === "error") return t("status.error");
  if (s.status === "queued") return t("status.queued");
  return `${stageLabel(s.stage)} ${Math.round(s.progress * 100)}%`;
}
