import { useCallback, useEffect, useRef, useState } from "react";
import { api, session as sessions, stored, store, type Background, type ConfigResponse, type QueueEntry, type RoomSession, type Song } from "./api";
import { audioContext } from "./audio";
import { Icon } from "./components/Icon";
import { Library } from "./components/Library";
import { Queue } from "./components/Queue";
import { RoomPage } from "./components/RoomPage";
import { RoomSettings } from "./components/RoomSettings";
import { Search } from "./components/Search";
import { Stage, type NowPlaying } from "./components/Stage";
import { t, type Key } from "./i18n";
import { loadSaved, refreshSavedDetails, useOnline, useSaved, watchConnection } from "./offline";
import { useHostRoom } from "./room";

type View = "stage" | "search" | "library" | "queue" | "room" | "settings";
const VIEWS: { id: View; label: Key; icon: string }[] = [
  { id: "stage", label: "nav.stage", icon: "stage" },
  { id: "search", label: "nav.search", icon: "search" },
  { id: "library", label: "nav.library", icon: "library" },
  { id: "queue", label: "nav.queue", icon: "queue" },
  { id: "room", label: "nav.room", icon: "users" },
  { id: "settings", label: "nav.settings", icon: "settings" },
];

function viewFromHash(): View {
  const v = location.hash.replace(/^#\/?/, "").split("/")[0] as View;
  return VIEWS.some((x) => x.id === v) ? v : "library";
}

/** The host's screen: the stage plus library, search, the room's queue, people and settings. */
export function App({ session, onLeave }: { session: RoomSession; onLeave: (reason?: string) => void }) {
  const [view, setView] = useState<View>(viewFromHash);
  const [songs, setSongs] = useState<Song[]>([]);
  const [queue, setQueue] = useState<QueueEntry[]>([]);
  const [config, setConfig] = useState<ConfigResponse | null>(null);
  const [backgrounds, setBackgrounds] = useState<Background[]>([]);
  const [now, setNow] = useState<NowPlaying | null>(null);
  const [chrome, setChrome] = useState(true);
  const [singerAsk, setSingerAsk] = useState<{ resolve: (v: string | null) => void } | null>(null);
  const [singerName, setSingerName] = useState(() => stored<string>("encore.singer") ?? "");
  const [bootFailed, setBootFailed] = useState(false);
  const playKey = useRef(0);
  const online = useOnline();
  const saved = useSaved();

  const go = useCallback((v: View) => {
    location.hash = `/${v}`;
    setView(v);
  }, []);

  useEffect(() => {
    const onHash = () => setView(viewFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const refreshSongs = useCallback(() => api.songs().then(setSongs).catch(() => {}), []);
  const refreshQueue = useCallback(() => api.queue().then(setQueue).catch(() => {}), []);
  const refreshBackgrounds = useCallback(() => api.backgrounds().then(setBackgrounds).catch(() => {}), []);
  const loadConfig = useCallback(() => api.roomConfig().then(setConfig), []);
  const room = useHostRoom(session.token, online, {
    onQueue: refreshQueue,
    onSettings: () => {
      void loadConfig().catch(() => {});
      void refreshBackgrounds();
    },
    onEnded: onLeave,
  });
  const refresh = useCallback(() => {
    void refreshSongs();
    void refreshQueue();
  }, [refreshSongs, refreshQueue]);

  const boot = useCallback(() => {
    setBootFailed(false);
    loadConfig().catch((e) => (e.status === 401 ? onLeave("unauthorized") : setBootFailed(true)));
    refresh();
    void refreshBackgrounds();
  }, [refresh, refreshBackgrounds, loadConfig, onLeave]);

  useEffect(() => {
    boot();
    void loadSaved();
  }, [boot]);

  // When Encore is unreachable, check back every few seconds and reload everything once it is there.
  useEffect(() => watchConnection(() => { boot(); void refreshSavedDetails(); }), [boot]);
  useEffect(() => {
    if (online) void refreshSavedDetails();
  }, [online]);

  // Poll faster while something is being processed.
  const busy = songs.some((s) => (s.status !== "ready" && s.status !== "error") || (s.status === "ready" && !!s.stage));
  useEffect(() => {
    if (!online) return;
    const id = window.setInterval(refresh, busy ? 1500 : 5000);
    return () => window.clearInterval(id);
  }, [refresh, busy, online]);

  const play = useCallback(
    (songId: string, singer = "") => {
      void audioContext().resume(); // unlock audio inside the click
      playKey.current += 1;
      setNow({ songId, singer, key: playKey.current });
      go("stage");
    },
    [go],
  );

  const playNext = useCallback(async () => {
    try {
      const q = await api.queue();
      const next = q.find((e) => e.status === "ready");
      if (!next) {
        setQueue(q);
        return;
      }
      await api.dequeue(next.id);
      void refreshQueue();
      play(next.song_id, next.singer);
    } catch {
      /* offline: the queue lives on the server */
    }
  }, [play, refreshQueue]);

  const askSinger = useCallback(
    () => new Promise<string | null>((resolve) => setSingerAsk({ resolve })),
    [],
  );

  const answerSinger = (v: string | null) => {
    if (v !== null) {
      setSingerName(v);
      store("encore.singer", v);
    }
    singerAsk?.resolve(v);
    setSingerAsk(null);
  };

  if (!config) {
    return (
      <div className="boot">
        <div className="hero-word small">encore</div>
        {bootFailed && (
          <div className="boot-msg">
            <p className="muted">{t("boot.unreachable")}</p>
            <button className="btn primary" onClick={boot}><Icon name="refresh" size={16} /> {t("common.retry")}</button>
            <button className="btn ghost" onClick={() => confirm(t("room.forgetConfirm")) && onLeave()}>{t("room.forget")}</button>
          </div>
        )}
      </div>
    );
  }

  const working = songs.filter((s) => s.status !== "ready" && s.status !== "error").length;
  const onStage = view === "stage";
  const people = room.info ? room.info.members.filter((m) => m.role !== "host").length : 0;

  return (
    <div className={`app ${onStage ? "on-stage" : ""} ${onStage && !chrome ? "nav-hidden" : ""} ${online ? "" : "offline"}`}>
      {!online && !onStage && (
        <div className="offline-bar">
          <Icon name="cloudOff" size={16} />
          <span>{Object.keys(saved).length ? t("offline.withSaved") : t("offline.noSaved")}</span>
        </div>
      )}
      <nav className="nav">
        <button className="logo" onClick={() => go("stage")}>
          <img className="logo-mark" src="/favicon.svg" alt="" width={28} height={28} />
          encore
        </button>
        <div className="tabs">
          {VIEWS.map((v) => (
            <button key={v.id} className={`tab ${view === v.id ? "on" : ""}`} onClick={() => go(v.id)}>
              <Icon name={v.icon} size={18} />
              <span>{t(v.label)}</span>
              {v.id === "queue" && queue.length > 0 && <span className="count">{queue.length}</span>}
              {v.id === "library" && working > 0 && <span className="count work">{working}</span>}
              {v.id === "room" && people > 0 && <span className="count">{people}</span>}
            </button>
          ))}
        </div>
      </nav>

      <main className="main">
        <div className={onStage ? "view" : "view hidden"}>
          <Stage
            key={now?.key ?? 0}
            now={now}
            online={online}
            settings={config.settings}
            queue={queue}
            backgrounds={backgrounds}
            onPlayNext={playNext}
            onIdle={() => go("search")}
            onChrome={setChrome}
            roomCode={room.info?.code ?? null}
            canSaveTiming={!!sessions.admin()}
            onPublish={room.publish}
            onRemote={room.setHandler}
          />
        </div>
        {view === "search" && <Search songs={songs} online={online} onPlay={(id) => play(id)} onChanged={refresh} askSinger={askSinger} />}
        {view === "library" && (
          <Library songs={songs} online={online} onPlay={(id) => play(id)} onChanged={refresh} askSinger={askSinger} onSearch={() => go("search")} />
        )}
        {view === "queue" && <Queue queue={queue} online={online} onChanged={refresh} onStart={playNext} onSearch={() => go("search")} />}
        {view === "room" && <RoomPage room={room} online={online} />}
        {view === "settings" && (
          <RoomSettings config={config} backgrounds={backgrounds} onSaved={setConfig} />
        )}
      </main>

      {singerAsk && (
        <div className="modal-back" onClick={() => answerSinger(null)}>
          <form
            className="modal small"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              answerSinger(singerName.trim());
            }}
          >
            <h3>{t("singer.title")}</h3>
            <input autoFocus value={singerName} onChange={(e) => setSingerName(e.target.value)} placeholder={t("singer.placeholder")} />
            <div className="row end">
              <button type="button" className="btn ghost" onClick={() => answerSinger(null)}>{t("common.cancel")}</button>
              <button type="submit" className="btn primary"><Icon name="queue" size={16} /> {t("singer.add")}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
