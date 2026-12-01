import { useCallback, useEffect, useRef, useState } from "react";
import { adminApi, api, fmtTime, type Background as Bg, type BackgroundMode, type QueueEntry, type Settings, type SongDetail } from "../api";
import { errorText, t, type Key } from "../i18n";
import { prefetchStems, StemPlayer } from "../audio";
import { DEFAULT_PALETTE, paletteFrom, type RGB } from "../palette";
import { formatCode, joinUrl, type Command, type StageState } from "../room";
import { Background } from "./Background";
import { Icon } from "./Icon";
import { Lyrics } from "./Lyrics";
import { QrCode } from "./QrCode";

export interface NowPlaying {
  songId: string;
  singer: string;
  key: number; // changes for every new play, even of the same song
}

interface Props {
  now: NowPlaying | null;
  online: boolean;
  settings: Settings;
  queue: QueueEntry[];
  backgrounds: Bg[];
  onPlayNext: () => void; // take the next entry off the queue and play it
  onIdle: () => void;
  onChrome: (visible: boolean) => void;
  /** The room: join code to show, state for the remotes, commands from them. */
  roomCode?: string | null;
  /** Lyrics timing ([ ]) is saved for everyone only when the admin is signed in on this browser. */
  canSaveTiming?: boolean;
  onPublish?: (s: StageState) => void;
  onRemote?: (fn: ((c: Command & { by: string }) => void) | null) => void;
}

const REMOTE_NOTE: Record<string, Key> = {
  toggle: "remoteNote.toggle", play: "remoteNote.play", pause: "remoteNote.pause", next: "remoteNote.next",
  restart: "remoteNote.restart", seek: "remoteNote.seek", skip: "remoteNote.seek", vocals: "remoteNote.vocals",
  volume: "remoteNote.volume", background: "remoteNote.background",
};

export const BG_OPTIONS: { mode: BackgroundMode; icon: string; label: Key }[] = [
  { mode: "aurora", icon: "sparkle", label: "bg.aurora" },
  { mode: "visualizer", icon: "wave", label: "bg.visualizer" },
  { mode: "cover", icon: "disc", label: "bg.cover" },
  { mode: "video", icon: "video", label: "bg.video" },
  { mode: "custom", icon: "image", label: "bg.custom" },
];

export function Stage({ now, online, settings, queue, backgrounds, onPlayNext, onIdle, onChrome, roomCode, canSaveTiming, onPublish, onRemote }: Props) {
  const [song, setSong] = useState<SongDetail | null>(null);
  const [player, setPlayer] = useState<StemPlayer | null>(null);
  const [loadPct, setLoadPct] = useState(0);
  const [error, setError] = useState("");
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const [vocals, setVocals] = useState(settings.default_vocals);
  const [volume, setVolume] = useState(1);
  const [bg, setBg] = useState<BackgroundMode>(settings.default_background);
  const [offset, setOffset] = useState(0);
  const [palette, setPalette] = useState<RGB[]>(DEFAULT_PALETTE);
  const [chrome, setChrome] = useState(true);
  const [ended, setEnded] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [blocked, setBlocked] = useState(false); // iOS wants a tap before it plays sound
  const [remoteNote, setRemoteNote] = useState("");
  const prefetchedFor = useRef("");
  const offsetRef = useRef(0);
  const hideTimer = useRef<number>(0);
  const seeking = useRef(false);

  const nextUp = queue.find((q) => q.status === "ready");
  const custom = backgrounds.find((b) => b.name === settings.custom_background) ?? backgrounds[0] ?? null;

  // ---- load song + stems ----
  useEffect(() => {
    setSong(null);
    setError("");
    setEnded(false);
    setCountdown(null);
    setPlaying(false);
    setBlocked(false);
    setPos(0);
    if (!now) return;
    let cancelled = false;
    const p = new StemPlayer();
    (async () => {
      try {
        const s = await api.song(now.songId);
        if (cancelled) return;
        if (!s.stems) throw new Error(t("stage.notProcessed"));
        setSong(s);
        setOffset(s.lyrics_offset || 0);
        offsetRef.current = s.lyrics_offset || 0;
        paletteFrom(s.cover).then((pal) => !cancelled && setPalette(pal));
        setLoadPct(0);
        await p.load(s.stems.instrumental, s.stems.vocals, (f) => !cancelled && setLoadPct(f));
        if (cancelled) return;
        p.onEnded = () => {
          setPlaying(false);
          setEnded(true);
        };
        p.onBlocked = setBlocked;
        setPlayer(p);
        const started = await p.play();
        if (cancelled) return;
        setPlaying(p.playing);
        setBlocked(!started);
        void api.played(s.id).catch(() => {});
      } catch (e) {
        if (!cancelled) setError(errorText(e));
      }
    })();
    return () => {
      cancelled = true;
      p.destroy();
      setPlayer(null);
    };
  }, [now]);

  useEffect(() => setVocals(settings.default_vocals), [settings.default_vocals, now]);
  useEffect(() => setBg(settings.default_background), [settings.default_background]);
  useEffect(() => player?.setVocals(vocals), [player, vocals]);
  useEffect(() => player?.setVolume(volume), [player, volume]);

  // ---- position ticker for the seek bar ----
  useEffect(() => {
    if (!player) return;
    const id = window.setInterval(() => {
      if (!seeking.current) setPos(player.currentTime);
    }, 250);
    return () => window.clearInterval(id);
  }, [player]);

  // ---- preload the next song's stems while this one plays ----
  const nextId = nextUp?.song_id ?? "";
  useEffect(() => {
    if (!settings.preload_next) {
      prefetchedFor.current = "";
      prefetchStems([]);
      return;
    }
    if (!online || !player?.playing || !nextId || prefetchedFor.current === nextId) return;
    if (pos < Math.min(15, player.duration / 2)) return;
    prefetchedFor.current = nextId;
    api
      .song(nextId)
      .then((s) => s.stems && prefetchStems([s.stems.instrumental, s.stems.vocals]))
      .catch(() => (prefetchedFor.current = ""));
  }, [pos, nextId, settings.preload_next, online, player]);

  // ---- auto advance ----
  useEffect(() => {
    if (!ended) return;
    if (!settings.auto_advance || !nextUp) {
      setCountdown(null);
      return;
    }
    setCountdown(settings.countdown_seconds);
  }, [ended]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (countdown === null) return;
    if (countdown <= 0) {
      setCountdown(null);
      onPlayNext();
      return;
    }
    const id = window.setTimeout(() => setCountdown((c) => (c === null ? null : c - 1)), 1000);
    return () => window.clearTimeout(id);
  }, [countdown, onPlayNext]);

  // ---- auto-hide controls ----
  const poke = useCallback(() => {
    setChrome(true);
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setChrome(false), 3200);
  }, []);
  useEffect(() => {
    if (!playing) {
      window.clearTimeout(hideTimer.current);
      setChrome(true);
    } else poke();
  }, [playing, poke]);
  useEffect(() => onChrome(chrome || !now), [chrome, now, onChrome]);

  const toggle = useCallback(() => {
    if (!player) return;
    if (ended) setEnded(false);
    if (player.playing && !blocked) {
      player.pause();
      setPlaying(false);
      return;
    }
    // Called straight from the tap, so iOS lets the audio start.
    void player.play().then((ok) => {
      setPlaying(player.playing);
      setBlocked(!ok);
    });
  }, [player, ended, blocked]);

  const saveOffset = useRef<number>(0);
  const changeOffset = useCallback(
    (delta: number) => {
      if (!song) return;
      const v = Math.round((offsetRef.current + delta) * 10) / 10;
      offsetRef.current = v;
      setOffset(v);
      window.clearTimeout(saveOffset.current);
      if (canSaveTiming) {
        saveOffset.current = window.setTimeout(() => void adminApi.patch(song.id, { lyrics_offset: v }).catch(() => {}), 600);
      }
    },
    [song, canSaveTiming],
  );

  const fullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen?.();
  };

  // ---- keyboard ----
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest("input, textarea, select")) return;
      if (!player) return;
      poke();
      switch (e.key) {
        case " ":
          e.preventDefault();
          toggle();
          break;
        case "ArrowLeft":
          player.seek(player.currentTime - 5);
          break;
        case "ArrowRight":
          player.seek(player.currentTime + 5);
          break;
        case "ArrowUp":
          e.preventDefault();
          setVocals((v) => Math.min(1, Math.round((v + 0.1) * 10) / 10));
          break;
        case "ArrowDown":
          e.preventDefault();
          setVocals((v) => Math.max(0, Math.round((v - 0.1) * 10) / 10));
          break;
        case "f":
          fullscreen();
          break;
        case "b": {
          const i = BG_OPTIONS.findIndex((o) => o.mode === bg);
          setBg(BG_OPTIONS[(i + 1) % BG_OPTIONS.length].mode);
          break;
        }
        case "[":
          changeOffset(-0.1);
          break;
        case "]":
          changeOffset(0.1);
          break;
        case "n":
          if (nextUp) onPlayNext();
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [player, toggle, poke, bg, changeOffset, nextUp, onPlayNext]);

  const lyricTime = useCallback(() => (player ? player.currentTime + offsetRef.current : 0), [player]);

  const duration = player?.duration || song?.duration || 0;
  const bgAvailable = BG_OPTIONS.filter(
    (o) => !((o.mode === "video" && (!song?.video || !online)) || (o.mode === "custom" && (!custom || !online))),
  ).map((o) => o.mode);

  // ---- party: publish the state for the guests' remote, take their commands ----
  const stateFor = useRef<() => StageState>(null!);
  stateFor.current = () => ({
    song: song ? { id: song.id, title: song.title, artist: song.artist, cover: song.cover } : null,
    singer: now?.singer ?? "",
    playing,
    blocked,
    loading: !!now && !player && !error,
    pos: Math.round((player?.currentTime ?? 0) * 10) / 10,
    duration: Math.round(duration * 10) / 10,
    vocals,
    volume,
    bg,
    bgAvailable,
    countdown,
    nextUp: nextUp ? { title: nextUp.title, singer: nextUp.singer } : null,
  });
  useEffect(() => {
    if (!onPublish) return;
    const push = () => onPublish(stateFor.current());
    push();
    const id = window.setInterval(push, 1000); // the position, and a resend after reconnects
    return () => window.clearInterval(id);
  }, [onPublish, song, player, playing, blocked, vocals, volume, bg, countdown, nextUp?.id, error, now]);

  const command = useRef<(c: Command & { by: string }) => void>(null!);
  command.current = (c) => {
    const startQueue = () => {
      if (nextUp) {
        setCountdown(null);
        onPlayNext();
      }
    };
    switch (c.action) {
      case "toggle":
      case "play":
        if (!player) return now ? undefined : startQueue();
        if (c.action === "toggle" || !player.playing || blocked) toggle();
        break;
      case "pause":
        if (player?.playing) {
          player.pause();
          setPlaying(false);
        }
        break;
      case "next":
        startQueue();
        break;
      case "restart":
        player?.seek(0);
        setPos(0);
        break;
      case "seek":
      case "skip":
        if (player) {
          player.seek(c.action === "seek" ? c.value : player.currentTime + c.value);
          setPos(player.currentTime);
        }
        break;
      case "vocals":
        setVocals(c.value);
        break;
      case "volume":
        setVolume(c.value);
        break;
      case "background":
        if (bgAvailable.includes(c.value)) setBg(c.value);
        break;
    }
    setRemoteNote(`${c.by}: ${REMOTE_NOTE[c.action] ? t(REMOTE_NOTE[c.action]) : c.action}`);
  };
  useEffect(() => {
    if (!onRemote) return;
    onRemote((c) => command.current(c));
    return () => onRemote(null);
  }, [onRemote]);
  useEffect(() => {
    if (!remoteNote) return;
    const id = window.setTimeout(() => setRemoteNote(""), 2200);
    return () => window.clearTimeout(id);
  }, [remoteNote]);

  const joinHint = roomCode ? (
    <div className="join-pill">
      <Icon name="users" size={16} />
      <span>{joinUrl().replace(/^https?:\/\//, "")}</span>
      <b>{formatCode(roomCode)}</b>
    </div>
  ) : null;
  const note = remoteNote ? <div className="remote-note">{remoteNote}</div> : null;

  // ---- empty stage ----
  if (!now) {
    return (
      <div className="stage" onMouseMove={poke}>
        <Background mode={bg === "video" ? "aurora" : bg} cover="" video={null} custom={online ? custom : null} player={null} palette={DEFAULT_PALETTE} />
        <div className="stage-empty">
          <div className="hero-word">encore</div>
          <p>{t("stage.idleText")}</p>
          {roomCode && (
            <div className="party-join compact">
              <QrCode text={`${joinUrl()}#${roomCode}`} size={132} />
              <div className="party-join-text">
                <div className="muted">{t("stage.joinAt")}</div>
                <div className="party-url">{joinUrl().replace(/^https?:\/\//, "")}</div>
                <div className="party-code">{formatCode(roomCode)}</div>
              </div>
            </div>
          )}
          {nextUp ? (
            <button className="btn primary big" onClick={onPlayNext}>
              <Icon name="play" /> {t("stage.startQueue", { title: nextUp.title })}
              {nextUp.singer ? ` (${nextUp.singer})` : ""}
            </button>
          ) : (
            <button className="btn primary big" onClick={onIdle}>
              <Icon name="search" /> {t("stage.findSong")}
            </button>
          )}
        </div>
        {note}
      </div>
    );
  }

  const vocPct = Math.round(vocals * 100);

  return (
    <div className={`stage ${chrome ? "" : "chrome-hidden"}`} onMouseMove={poke} onTouchStart={poke}>
      <Background mode={bg} cover={song?.cover ?? ""} video={online ? song?.video : null} custom={online ? custom : null} player={player} palette={palette} />

      {song && player && (
        <Lyrics
          lines={song.lyrics}
          synced={!!song.lyrics_synced}
          time={lyricTime}
          duration={duration}
          title={song.title}
          artist={song.artist}
          singer={now.singer}
          scale={settings.lyrics_font_scale}
        />
      )}

      {!player && !error && (
        <div className="loading">
          {song && <img src={song.cover} alt="" className="loading-cover" />}
          <div className="loading-title">{song ? `${song.title}` : t("common.loading")}</div>
          <div className="bar"><span style={{ width: `${Math.round(loadPct * 100)}%` }} /></div>
        </div>
      )}
      {error && (
        <div className="loading">
          <div className="loading-title">{t("stage.couldNotStart")}</div>
          <p className="muted">{error}</p>
        </div>
      )}

      {song && (
        <div className="stage-top">
          <div className="np">
            <img src={song.cover} alt="" />
            <div>
              <div className="np-title">{song.title}</div>
              <div className="np-artist">
                {song.artist}
                {now.singer ? <span className="np-singer"> · {t("stage.sungBy", { name: now.singer })}</span> : null}
              </div>
            </div>
          </div>
          <div className="stage-top-right">
            {nextUp && (
              <div className="upnext">
                <span className="muted">{t("stage.upNext")}</span>
                <b>{nextUp.singer || t("stage.someone")}</b>
                <span>{nextUp.title}</span>
              </div>
            )}
            {joinHint}
          </div>
        </div>
      )}
      {note}

      {countdown !== null && nextUp && (
        <div className="countdown">
          <div className="muted">{t("stage.upNext")}</div>
          <div className="cd-singer">{nextUp.singer || t("stage.nextSinger")}</div>
          <div className="cd-song">{nextUp.title} · {nextUp.artist}</div>
          <div className="cd-num">{countdown}</div>
          <div className="row">
            <button className="btn primary" onClick={() => { setCountdown(null); onPlayNext(); }}>{t("stage.startNow")}</button>
            <button className="btn" onClick={() => setCountdown(null)}>{t("stage.wait")}</button>
          </div>
        </div>
      )}

      {blocked && player && countdown === null && (
        <button className="tap-to-play" onClick={toggle}>
          <span className="tap-icon"><Icon name="play" size={40} /></span>
          <span className="tap-title">{pos > 0.5 ? t("stage.tapContinue") : t("stage.tapStart")}</span>
          <span className="muted">{t("stage.tapText")}</span>
        </button>
      )}

      {player && (
        <div className="controls" onMouseMove={(e) => e.stopPropagation()} onMouseEnter={() => { window.clearTimeout(hideTimer.current); setChrome(true); }} onMouseLeave={poke}>
          <div className="seek">
            <span className="time">{fmtTime(pos)}</span>
            <input
              type="range"
              min={0}
              max={duration || 1}
              step={0.1}
              value={pos}
              onPointerDown={() => (seeking.current = true)}
              onChange={(e) => setPos(Number(e.target.value))}
              onPointerUp={(e) => {
                seeking.current = false;
                player.seek(Number((e.target as HTMLInputElement).value));
              }}
              onKeyUp={(e) => player.seek(Number((e.target as HTMLInputElement).value))}
              style={{ "--v": `${(pos / (duration || 1)) * 100}%` } as React.CSSProperties}
            />
            <span className="time">{fmtTime(duration)}</span>
          </div>
          <div className="controls-row">
            <div className="group">
              <button className="icon-btn play" onClick={toggle} title={t("stage.playPause")}>
                <Icon name={playing ? "pause" : "play"} size={26} />
              </button>
              <button className="icon-btn" onClick={onPlayNext} disabled={!nextUp} title={t("stage.nextInQueue")}>
                <Icon name="next" />
              </button>
            </div>

            <label className="slider vocals" title={t("stage.guideVocals")}>
              <Icon name={vocals === 0 ? "micOff" : "mic"} />
              <span className="slider-label">{t("stage.vocals")}</span>
              <input
                type="range" min={0} max={1} step={0.01} value={vocals}
                onChange={(e) => setVocals(Number(e.target.value))}
                style={{ "--v": `${vocPct}%` } as React.CSSProperties}
              />
              <span className="slider-val">{vocPct}%</span>
            </label>

            <label className="slider volume" title={t("stage.volume")}>
              <Icon name="volume" />
              <input
                type="range" min={0} max={1} step={0.01} value={volume}
                onChange={(e) => setVolume(Number(e.target.value))}
                style={{ "--v": `${volume * 100}%` } as React.CSSProperties}
              />
            </label>

            <div className="group bgpick" title={t("stage.backgroundKey")}>
              {BG_OPTIONS.map((o) => {
                const unavailable = !bgAvailable.includes(o.mode);
                return (
                  <button
                    key={o.mode}
                    className={`icon-btn ${bg === o.mode ? "on" : ""}`}
                    onClick={() => setBg(o.mode)}
                    disabled={unavailable}
                    title={unavailable ? t("stage.notAvailable", { name: t(o.label) }) : t(o.label)}
                  >
                    <Icon name={o.icon} size={18} />
                  </button>
                );
              })}
            </div>

            <div className="group offset" title={canSaveTiming ? t("stage.timing") : t("stage.timingLocal")}>
              <button className="icon-btn small" onClick={() => changeOffset(-0.1)}>−</button>
              <span className="offset-val">{offset > 0 ? "+" : ""}{offset.toFixed(1)}s</span>
              <button className="icon-btn small" onClick={() => changeOffset(0.1)}>+</button>
            </div>

            {document.fullscreenEnabled && (
              <button className="icon-btn" onClick={fullscreen} title={t("stage.fullscreen")}>
                <Icon name="fullscreen" />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
