import { useCallback, useEffect, useRef, useState } from "react";
import { api, fmtTime, statusLabel, store, stored, type ApiError, type Member, type QueueEntry, type Role, type RoomInfo, type RoomSession, type SearchResult, type Song } from "../api";
import { Icon } from "../components/Icon";
import { MemberList } from "../components/RoomPage";
import { QrCode } from "../components/QrCode";
import { BG_OPTIONS } from "../components/Stage";
import { errorText, t, type Key } from "../i18n";
import { formatCode, isAdminRole, isFull, joinUrl, roomApi, RoomSocket, type Command, type RoomMessage, type StageState } from "../room";

type Tab = "now" | "queue" | "add" | "people";

const ERR: Record<string, Key> = {
  slow_down: "remote.slowDown",
  admins_only: "error.admins_only",
  stage_offline: "remote.stageOffline",
};

/** The phone in a room: remote for admins, queue and "add song" for everyone. */
export function RemoteApp({ session, onLeave }: { session: RoomSession; onLeave: (reason?: string) => void }) {
  const [tab, setTab] = useState<Tab>("now");
  const [stage, setStage] = useState<Partial<StageState>>({});
  const [stageAt, setStageAt] = useState(0);
  const [hostOnline, setHostOnline] = useState(true);
  const [connected, setConnected] = useState(false);
  const [role, setRole] = useState<Role>(session.role);
  const [room, setRoom] = useState<{ id: string; name: string } | RoomInfo | null>(null);
  const [queue, setQueue] = useState<QueueEntry[]>([]);
  const [toast, setToast] = useState("");
  const socket = useRef<RoomSocket | null>(null);
  const admin = isAdminRole(role);

  const flash = useCallback((msg: string) => setToast(msg), []);
  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(""), 2600);
    return () => window.clearTimeout(id);
  }, [toast]);

  const gone = useCallback((e: unknown) => {
    if ((e as ApiError).status === 401) onLeave("unauthorized");
  }, [onLeave]);

  const changeRole = useCallback(
    (r: Role, announce: boolean) => {
      setRole((old) => {
        if (announce && old !== r) flash(r === "admin" ? t("remote.nowAdmin") : t("remote.nowMember"));
        return r;
      });
      store("encore.room", { ...session, role: r });
    },
    [session, flash],
  );

  const refreshQueue = useCallback(() => {
    api.queue().then(setQueue, gone);
  }, [gone]);

  const loadRoom = useCallback(() => {
    roomApi.get().then((r) => {
      setRoom(r.room);
      setStage(r.state);
      setStageAt(performance.now());
      setHostOnline(r.host_online);
      changeRole(r.member.role, false);
    }, gone);
  }, [gone, changeRole]);

  useEffect(() => {
    loadRoom();
    refreshQueue();
    const s = new RoomSocket(
      session.token,
      (m: RoomMessage) => {
        if (m.type === "state") {
          setStage(m.state ?? {});
          setStageAt(performance.now());
          setHostOnline(!!m.host_online);
        } else if (m.type === "welcome") changeRole(m.member.role, false);
        else if (m.type === "role") {
          changeRole(m.member.role, true);
          loadRoom();
        } else if (m.type === "room") loadRoom();
        else if (m.type === "members") setRoom((r) => (isFull(r) ? { ...r, members: m.members } : r));
        else if (m.type === "queue") refreshQueue();
        else if (m.type === "error") flash(ERR[m.code] ? t(ERR[m.code]) : String(m.detail ?? m.code));
        else if (m.type === "ended") onLeave(m.reason);
      },
      setConnected,
    );
    socket.current = s;
    // Phones suspend background tabs: reconnect and catch up when it is visible again.
    const wake = () => {
      if (document.visibilityState !== "visible") return;
      s.nudge();
      refreshQueue();
    };
    document.addEventListener("visibilitychange", wake);
    // processing progress of queued songs is not pushed, so look again now and then
    const poll = window.setInterval(() => document.visibilityState === "visible" && refreshQueue(), 5000);
    return () => {
      document.removeEventListener("visibilitychange", wake);
      window.clearInterval(poll);
      s.close();
    };
  }, [session.token, refreshQueue, loadRoom, onLeave, flash, changeRole]);

  useEffect(() => {
    if (!admin && tab === "people") setTab("now");
  }, [admin, tab]);

  const send = useCallback(
    (c: Command) => {
      if (!socket.current?.send({ type: "cmd", ...c })) flash(t("remote.notConnected"));
    },
    [flash],
  );

  const leave = async () => {
    if (!confirm(t("remote.leaveConfirm"))) return;
    await roomApi.leave().catch(() => {});
    onLeave();
  };

  const mine = queue.filter((q) => q.mine).length;
  const roleName = role === "admin" ? t("role.admin") : t("role.member");

  return (
    <div className="guest">
      <header className="guest-head">
        <img src="/favicon.svg" alt="" width={28} height={28} />
        <div className="grow">
          <div className="guest-title">{room?.name || t("room.unnamed")}</div>
          <div className="muted small">
            <span className={`dot ${connected && hostOnline ? "on" : ""}`} />{" "}
            {!connected ? t("room.connecting") : hostOnline ? `${session.name} · ${roleName}` : t("remote.stageOffline")}
          </div>
        </div>
        <button className="icon-btn small" onClick={leave} aria-label={t("remote.leave")} title={t("remote.leave")}>
          <Icon name="logout" size={18} />
        </button>
      </header>

      <main className="guest-main">
        {tab === "now" && <NowPlaying stage={stage} stageAt={stageAt} send={send} queue={queue} onAdd={() => setTab("add")} admin={admin} />}
        {tab === "queue" && <RemoteQueue queue={queue} admin={admin} onChanged={refreshQueue} onAdd={() => setTab("add")} flash={flash} />}
        {tab === "add" && <AddSongs name={session.name} flash={flash} onAdded={refreshQueue} />}
        {tab === "people" && isFull(room) && <People room={room} me={session.memberId} flash={flash} onChanged={loadRoom} />}
      </main>

      {toast && <div className="guest-toast" role="status">{toast}</div>}

      <nav className="guest-tabs">
        <button className={tab === "now" ? "on" : ""} onClick={() => setTab("now")}>
          <Icon name="mic" /> <span>{admin ? t("remote.tabRemote") : t("remote.tabNow")}</span>
        </button>
        <button className={tab === "queue" ? "on" : ""} onClick={() => setTab("queue")}>
          <Icon name="queue" /> <span>{t("remote.tabQueue")}{queue.length ? ` (${queue.length})` : ""}</span>
          {mine > 0 && <span className="count">{mine}</span>}
        </button>
        <button className={tab === "add" ? "on" : ""} onClick={() => setTab("add")}>
          <Icon name="plus" /> <span>{t("remote.tabAdd")}</span>
        </button>
        {admin && (
          <button className={tab === "people" ? "on" : ""} onClick={() => setTab("people")}>
            <Icon name="users" /> <span>{t("room.people")}</span>
          </button>
        )}
      </nav>
    </div>
  );
}

/** A slider that follows the stage, except while the guest drags it. Sends at most every 120 ms. */
function useRemoteValue(remote: number | undefined, sendValue: (v: number) => void) {
  const [draft, setDraft] = useState<number | null>(null);
  const last = useRef(0);
  const pending = useRef<number | null>(null);
  const timer = useRef(0);
  const release = useRef(0);
  const change = (v: number) => {
    setDraft(v);
    pending.current = v;
    window.clearTimeout(release.current);
    release.current = window.setTimeout(() => setDraft(null), 1500); // then trust the stage again
    const wait = 120 - (Date.now() - last.current);
    if (wait <= 0) {
      last.current = Date.now();
      sendValue(v);
      pending.current = null;
    } else {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        last.current = Date.now();
        if (pending.current !== null) sendValue(pending.current);
        pending.current = null;
      }, wait);
    }
  };
  return [draft ?? remote ?? 0, change] as const;
}

function NowPlaying({
  stage, stageAt, send, queue, onAdd, admin,
}: {
  stage: Partial<StageState>;
  stageAt: number;
  send: (c: Command) => void;
  queue: QueueEntry[];
  onAdd: () => void;
  admin: boolean;
}) {
  const [, tick] = useState(0);
  const [seekDraft, setSeekDraft] = useState<number | null>(null);
  const [coverFailed, setCoverFailed] = useState(false);
  useEffect(() => setCoverFailed(false), [stage.song?.cover]);
  const [vocals, setVocals] = useRemoteValue(stage.vocals, (v) => send({ action: "vocals", value: v }));
  const [volume, setVolume] = useRemoteValue(stage.volume, (v) => send({ action: "volume", value: v }));

  useEffect(() => {
    if (!stage.playing) return;
    const id = window.setInterval(() => tick((n) => n + 1), 250);
    return () => window.clearInterval(id);
  }, [stage.playing]);

  const duration = stage.duration ?? 0;
  const livePos = Math.min(duration, (stage.pos ?? 0) + (stage.playing ? (performance.now() - stageAt) / 1000 : 0));
  const pos = seekDraft ?? livePos;
  const ready = queue.find((q) => q.status === "ready");

  if (!stage.song) {
    return (
      <div className="guest-idle">
        <Icon name="mic" size={40} />
        <h2>{stage.loading ? t("remote.loadingSong") : t("remote.nothingPlaying")}</h2>
        {ready ? (
          <>
            <p className="muted">{t("remote.next", { title: ready.title })}{ready.singer ? ` (${ready.singer})` : ""}</p>
            {admin ? (
              <button className="btn primary big" onClick={() => send({ action: "play" })}>
                <Icon name="play" /> {t("remote.startQueue")}
              </button>
            ) : (
              <p className="muted small">{t("remote.adminStarts")}</p>
            )}
          </>
        ) : (
          <>
            <p className="muted">{t("remote.addFirst")}</p>
            <button className="btn primary big" onClick={onAdd}><Icon name="plus" /> {t("remote.addSong")}</button>
          </>
        )}
      </div>
    );
  }

  const vocPct = Math.round(vocals * 100);
  return (
    <div className="remote">
      <div className="remote-song">
        {stage.song.cover && !coverFailed ? (
          <img src={stage.song.cover} alt="" onError={() => setCoverFailed(true)} />
        ) : (
          <div className="cover-ph"><Icon name="disc" size={56} /></div>
        )}
        <div className="remote-title">{stage.song.title}</div>
        <div className="muted">
          {stage.song.artist}
          {stage.singer ? ` · ${t("stage.sungBy", { name: stage.singer })}` : ""}
        </div>
      </div>

      {stage.countdown != null && stage.nextUp && (
        <div className="hint">
          {t("remote.nextIn", { n: stage.countdown, name: stage.nextUp.singer || t("stage.someone"), title: stage.nextUp.title })}
        </div>
      )}
      {stage.blocked && <div className="hint">{t("remote.needsTap")}</div>}

      {!admin && (
        <>
          <div className="seek readonly">
            <span className="time">{fmtTime(pos)}</span>
            <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={duration} aria-valuenow={Math.round(pos)}>
              <span style={{ width: `${(pos / (duration || 1)) * 100}%` }} />
            </div>
            <span className="time">{fmtTime(duration)}</span>
          </div>
          {stage.nextUp && (
            <div className="next-card">
              <span className="muted small">{t("stage.upNext")}</span>
              <b>{stage.nextUp.singer || t("stage.someone")}</b>
              <span className="muted ellipsis">{stage.nextUp.title}</span>
            </div>
          )}
          <p className="muted small member-note">{t("remote.memberNote")}</p>
          <button className="btn primary big" onClick={onAdd}><Icon name="plus" /> {t("remote.addSong")}</button>
        </>
      )}

      {admin && (<>
      <div className="seek">
        <span className="time">{fmtTime(pos)}</span>
        <input
          type="range" min={0} max={duration || 1} step={0.5} value={pos}
          onChange={(e) => setSeekDraft(Number(e.target.value))}
          onPointerUp={(e) => {
            send({ action: "seek", value: Number((e.target as HTMLInputElement).value) });
            window.setTimeout(() => setSeekDraft(null), 800);
          }}
          onKeyUp={(e) => send({ action: "seek", value: Number((e.target as HTMLInputElement).value) })}
          style={{ "--v": `${(pos / (duration || 1)) * 100}%` } as React.CSSProperties}
          aria-label={t("remote.position")}
        />
        <span className="time">{fmtTime(duration)}</span>
      </div>

      <div className="remote-buttons">
        <button className="icon-btn" onClick={() => send({ action: "restart" })} aria-label={t("remote.restart")}><Icon name="restart" /></button>
        <button className="icon-btn" onClick={() => send({ action: "skip", value: -10 })} aria-label={t("remote.back10")}><Icon name="rewind" /></button>
        <button className="icon-btn play" onClick={() => send({ action: "toggle" })} aria-label={stage.playing ? t("remote.pause") : t("remote.play")}>
          <Icon name={stage.playing ? "pause" : "play"} size={30} />
        </button>
        <button className="icon-btn" onClick={() => send({ action: "skip", value: 10 })} aria-label={t("remote.forward10")}><Icon name="forward" /></button>
        <button className="icon-btn" onClick={() => send({ action: "next" })} disabled={!stage.nextUp} aria-label={t("remote.nextSong")}><Icon name="next" /></button>
      </div>

      <label className="slider vocals">
        <Icon name={vocals === 0 ? "micOff" : "mic"} />
        <span className="slider-label">{t("stage.vocals")}</span>
        <input
          type="range" min={0} max={1} step={0.01} value={vocals}
          onChange={(e) => setVocals(Number(e.target.value))}
          style={{ "--v": `${vocPct}%` } as React.CSSProperties}
        />
        <span className="slider-val">{vocPct}%</span>
      </label>

      <label className="slider vocals">
        <Icon name="volume" />
        <span className="slider-label">{t("stage.volume")}</span>
        <input
          type="range" min={0} max={1} step={0.01} value={volume}
          onChange={(e) => setVolume(Number(e.target.value))}
          style={{ "--v": `${Math.round(volume * 100)}%` } as React.CSSProperties}
        />
        <span className="slider-val">{Math.round(volume * 100)}%</span>
      </label>

      <div className="remote-bg">
        {BG_OPTIONS.map((o) => (
          <button
            key={o.mode}
            className={`bg-chip ${stage.bg === o.mode ? "on" : ""}`}
            disabled={!stage.bgAvailable?.includes(o.mode)}
            onClick={() => send({ action: "background", value: o.mode })}
          >
            <Icon name={o.icon} size={18} />
            <span>{t(o.label)}</span>
          </button>
        ))}
      </div>
      </>)}
    </div>
  );
}

function RemoteQueue({
  queue, admin, onChanged, onAdd, flash,
}: {
  queue: QueueEntry[];
  admin: boolean;
  onChanged: () => void;
  onAdd: () => void;
  flash: (m: string) => void;
}) {
  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      onChanged();
    } catch (e) {
      flash(errorText(e));
    }
  };
  const move = (i: number, d: number) => {
    const ids = queue.map((q) => q.id);
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    void run(() => api.reorder(ids));
  };

  if (!queue.length) {
    return (
      <div className="guest-idle">
        <Icon name="queue" size={40} />
        <h2>{t("remote.queueEmpty")}</h2>
        <button className="btn primary big" onClick={onAdd}><Icon name="plus" /> {t("remote.addSong")}</button>
      </div>
    );
  }
  return (
    <div className="queue">
      {admin && (
        <div className="row end queue-tools">
          <button className="btn ghost" onClick={() => confirm(t("queue.clearConfirm")) && run(() => api.clearQueue())}>
            <Icon name="trash" size={16} /> {t("queue.clear")}
          </button>
        </div>
      )}
      {queue.map((q, i) => (
        <div className={`qrow ${q.mine ? "mine" : ""}`} key={q.id}>
          <div className="qnum">{i + 1}</div>
          <img src={q.cover} alt="" />
          <div className="grow">
            <div className="qsinger">{q.singer || t("queue.anyone")}{q.mine && <span className="mine-tag">{t("remote.youAdded")}</span>}</div>
            <div className="muted small ellipsis">{q.title} · {q.artist}{q.duration ? ` · ${fmtTime(q.duration)}` : ""}</div>
            {q.status !== "ready" && <div className={`pill ${q.status}`}>{statusLabel(q)}</div>}
          </div>
          {q.status === "error" && (
            <button
              className="icon-btn small"
              aria-label={t("library.retry")}
              title={t("library.retry")}
              onClick={() => run(async () => {
                await api.retry(q.song_id);
                flash(t("remote.retrying", { title: q.title }));
              })}
            >
              <Icon name="refresh" size={16} />
            </button>
          )}
          {admin && (
            <>
              <button className="icon-btn small" onClick={() => move(i, -1)} disabled={i === 0} aria-label={t("queue.up")}><Icon name="up" size={16} /></button>
              <button className="icon-btn small" onClick={() => move(i, 1)} disabled={i === queue.length - 1} aria-label={t("queue.down")}><Icon name="down" size={16} /></button>
            </>
          )}
          {(q.mine || admin) && (
            <button className="icon-btn small" aria-label={t("common.remove")} onClick={() => run(() => api.dequeue(q.id))}>
              <Icon name="x" size={16} />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

function People({ room, me, flash, onChanged }: { room: RoomInfo; me: string; flash: (m: string) => void; onChanged: () => void }) {
  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      onChanged();
    } catch (e) {
      flash(errorText(e));
    }
  };
  const url = joinUrl();
  const sorted: Member[] = [...room.members].sort((a, b) => (a.role === "host" ? -1 : b.role === "host" ? 1 : a.joined_at - b.joined_at));
  return (
    <div className="people">
      <div className="party-join small-join">
        <QrCode text={`${url}#${room.code}`} size={140} />
        <div className="party-join-text">
          <div className="muted small">{t("remote.invite")}</div>
          <div className="party-code">{formatCode(room.code)}</div>
          <div className="muted small">{url.replace(/^https?:\/\//, "")}</div>
        </div>
      </div>
      <p className="muted small roles-note">{t("room.rolesNote")}</p>
      <MemberList
        members={sorted}
        me={me}
        onRole={(id, role) => void run(() => roomApi.setRole(id, role))}
        onKick={(id) => void run(() => roomApi.kick(id))}
      />
    </div>
  );
}

type LibSort = "popular" | "new" | "az";

/** Lowercase without accents, so "beyonce" finds "Beyoncé". */
function fold(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

function AddSongs({ name, flash, onAdded }: { name: string; flash: (m: string) => void; onAdded: () => void }) {
  const [q, setQ] = useState("");
  const [singer, setSinger] = useState(name);
  const [library, setLibrary] = useState<Song[] | null>(null);
  const [sort, setSort] = useState<LibSort>(() => stored<LibSort>("encore.guest-sort") ?? "popular");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [added, setAdded] = useState<Set<string>>(new Set());
  const seq = useRef(0);

  useEffect(() => {
    api.songs().then((s) => setLibrary(s.filter((x) => x.status === "ready")), () => setLibrary([]));
  }, []);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setResults([]);
      setBusy(false);
      return;
    }
    const id = window.setTimeout(async () => {
      const n = ++seq.current;
      setBusy(true);
      setError("");
      try {
        const r = await api.search(term);
        if (n === seq.current) setResults(r);
      } catch (e) {
        if (n === seq.current) setError(errorText(e));
      } finally {
        if (n === seq.current) setBusy(false);
      }
    }, 500);
    return () => window.clearTimeout(id);
  }, [q]);

  const add = async (song: { id: string; title: string } & Partial<SearchResult>, ready: boolean) => {
    try {
      const { thumb: _t, status: _s, ...meta } = song as SearchResult;
      await api.enqueue(ready ? { id: song.id } : meta, singer.trim());
      setAdded((s) => new Set(s).add(song.id));
      flash(ready ? t("remote.added", { title: song.title }) : t("remote.addedPreparing", { title: song.title }));
      onAdded();
    } catch (e) {
      flash(errorText(e));
    }
  };

  const term = fold(q.trim());
  const libIds = new Set((library ?? []).map((s) => s.id));
  const libShown = (library ?? [])
    .filter((s) => !term || fold(`${s.title} ${s.artist} ${s.album}`).includes(term))
    .sort((a, b) =>
      sort === "az"
        ? a.title.localeCompare(b.title)
        : sort === "new"
          ? b.created_at - a.created_at
          : b.play_count - a.play_count || (b.last_played_at ?? 0) - (a.last_played_at ?? 0),
    );
  const webShown = results.filter((r) => !libIds.has(r.id));
  const pickSort = (v: LibSort) => {
    setSort(v);
    store("encore.guest-sort", v);
  };

  const addButton = (id: string, onClick: () => void, label: string) => (
    <button className={`btn add-btn ${added.has(id) ? "done" : "primary"}`} onClick={onClick} aria-label={label}>
      <Icon name={added.has(id) ? "check" : "plus"} size={18} />
    </button>
  );

  const SORTS: { id: LibSort; label: Key }[] = [
    { id: "popular", label: "remote.sortPopular" },
    { id: "new", label: "remote.sortNew" },
    { id: "az", label: "remote.sortAz" },
  ];

  return (
    <div className="add-songs">
      <div className="searchbar">
        <Icon name="search" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("remote.searchPlaceholder")} spellCheck={false} enterKeyHint="search" />
        {busy ? <span className="spinner" /> : q && (
          <button className="icon-btn small" onClick={() => setQ("")} aria-label={t("remote.clearSearch")}><Icon name="x" size={16} /></button>
        )}
      </div>
      <label className="singer-chip">
        <Icon name="mic" size={16} />
        <span>{t("remote.singer")}</span>
        <input value={singer} onChange={(e) => setSinger(e.target.value)} maxLength={24} placeholder={name} />
      </label>
      {error && <div className="alert">{error}</div>}

      {(libShown.length > 0 || !term) && (
        <div className="list-head">
          <h3>{t("remote.inLibrary")} <span className="muted">{library ? libShown.length : ""}</span></h3>
          {!term && (library?.length ?? 0) > 1 && (
            <div className="seg" role="tablist" aria-label={t("library.sort")}>
              {SORTS.map((v) => (
                <button key={v.id} className={sort === v.id ? "on" : ""} onClick={() => pickSort(v.id)} role="tab" aria-selected={sort === v.id}>
                  {t(v.label)}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {library === null && <div className="list-note"><span className="spinner" /></div>}
      {library?.length === 0 && !term && <p className="muted small list-note">{t("remote.libraryEmpty")}</p>}
      <div className="results">
        {libShown.map((s) => (
          <div className="result" key={s.id}>
            <img src={s.cover || "/favicon.svg"} alt="" loading="lazy" />
            <div className="result-text">
              <div className="result-title">{s.title}</div>
              <div className="muted">{s.artist}{s.duration ? ` · ${fmtTime(s.duration)}` : ""}</div>
            </div>
            <div className="result-actions">{addButton(s.id, () => add(s, true), t("remote.addToQueue", { title: s.title }))}</div>
          </div>
        ))}
      </div>

      {term.length >= 2 && (webShown.length > 0 || busy) && (
        <>
          <div className="list-head"><h3>{t("remote.fromYtm")}</h3></div>
          <p className="muted small list-note">{t("remote.prepareNote")}</p>
          <div className="results">
            {webShown.map((r) => (
              <div className="result" key={r.id}>
                <img src={r.thumb} alt="" loading="lazy" />
                <div className="result-text">
                  <div className="result-title">{r.title}</div>
                  <div className="muted">{r.artist}{r.duration ? ` · ${fmtTime(r.duration)}` : ""}</div>
                  {r.status && r.status !== "ready" && <div className={`pill ${r.status}`}>{r.status === "error" ? t("remote.failedRetry") : t("remote.preparing")}</div>}
                </div>
                <div className="result-actions">{addButton(r.id, () => add(r, false), t("remote.addToQueue", { title: r.title }))}</div>
              </div>
            ))}
          </div>
        </>
      )}
      {term.length >= 2 && !busy && !libShown.length && !webShown.length && !error && <p className="muted list-note">{t("remote.nothingFound")}</p>}
    </div>
  );
}
