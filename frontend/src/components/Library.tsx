import { useEffect, useMemo, useState } from "react";
import { adminApi, api, fmtTime, stageLabel, statusLabel, type Song } from "../api";
import { errorText, t, tn } from "../i18n";
import { offlineCapable, removeSong, saveSong, useSaved, useSaving, type SavedSong } from "../offline";
import { Icon } from "./Icon";
import { LyricsEditor } from "./LyricsEditor";

interface Props {
  songs: Song[];
  online: boolean;
  /** Room: sing and queue songs. Admin (manage): edit lyrics, process again, delete. */
  onPlay?: (id: string) => void;
  onChanged: () => void;
  askSinger?: () => Promise<string | null>;
  onSearch: () => void;
  manage?: { models: Record<string, string> };
}

type Sort = "recent" | "title" | "artist" | "played";

/** A saved song the cached library list does not know about (e.g. the list was never cached). */
function fromSaved(s: SavedSong): Song {
  return {
    id: s.id, title: s.title, artist: s.artist, album: "", duration: s.duration, thumbnail: "", cover: s.cover,
    status: "ready", stage: "", progress: 1, error: "", model: "", lyrics_synced: 1, lyrics_source: "",
    has_video: 0, has_cover: 1, play_count: 0, last_played_at: null, created_at: s.savedAt / 1000,
  };
}

export function Library({ songs, online, onPlay, onChanged, askSinger, onSearch, manage }: Props) {
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<Sort>("recent");
  const [menu, setMenu] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const saved = useSaved();
  const saving = useSaving();

  const list = useMemo(() => {
    let pool = songs;
    if (!online) {
      // Offline only what is on this device can play.
      const known = new Set(songs.map((s) => s.id));
      pool = [...songs.filter((s) => saved[s.id]), ...Object.values(saved).filter((s) => !known.has(s.id)).map(fromSaved)];
    }
    const f = filter.trim().toLowerCase();
    const out = pool.filter((s) => !f || `${s.title} ${s.artist} ${s.album}`.toLowerCase().includes(f));
    const cmp: Record<Sort, (a: Song, b: Song) => number> = {
      recent: (a, b) => b.created_at - a.created_at,
      title: (a, b) => a.title.localeCompare(b.title),
      artist: (a, b) => a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title),
      played: (a, b) => b.play_count - a.play_count,
    };
    return out.sort(cmp[sort]);
  }, [songs, filter, sort, online, saved]);

  const act = async (fn: () => Promise<unknown>) => {
    setMenu(null);
    try {
      await fn();
    } catch (e) {
      alert(errorText(e));
    }
    onChanged();
  };

  if (!list.length && !filter) {
    return (
      <div className="page center">
        <div className="empty">
          <Icon name={online ? "library" : "cloudOff"} size={40} />
          {online ? (
            <>
              <h2>{t("library.emptyTitle")}</h2>
              <p className="muted">{t("library.emptyText")}</p>
              <button className="btn primary" onClick={onSearch}>
                <Icon name="search" size={16} /> {t("library.searchSongs")}
              </button>
            </>
          ) : (
            <>
              <h2>{t("library.noDeviceSongs")}</h2>
              <p className="muted">{offlineCapable ? t("library.noDeviceSongsText") : t("library.offlineNeedsHttps")}</p>
            </>
          )}
        </div>
      </div>
    );
  }

  const current = list.find((s) => s.id === menu);

  return (
    <div className="page">
      <div className="toolbar">
        <div className="searchbar small">
          <Icon name="search" size={18} />
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={tn("library.filter", list.length)} />
        </div>
        <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label={t("library.sort")}>
          <option value="recent">{t("library.sortRecent")}</option>
          <option value="title">{t("library.sortTitle")}</option>
          <option value="artist">{t("library.sortArtist")}</option>
          <option value="played">{t("library.sortPlayed")}</option>
        </select>
        {manage && <button className="btn" onClick={onSearch}><Icon name="plus" size={16} /> {t("library.addSongs")}</button>}
      </div>
      <div className="grid">
        {list.map((s) => {
          const progress = saving[s.id];
          return (
            <div className={`card ${s.status}`} key={s.id}>
              <button
                className="card-art"
                onClick={() => (onPlay && s.status === "ready" ? onPlay(s.id) : setMenu(s.id))}
                disabled={!!onPlay && s.status !== "ready" && s.status !== "error"}
                aria-label={onPlay ? t("library.sing", { title: s.title }) : s.title}
              >
                <img src={s.cover} alt="" loading="lazy" />
                {s.status === "ready" ? (
                  onPlay && <span className="card-play"><Icon name="play" size={28} /></span>
                ) : (
                  <span className="card-status">
                    <span>{statusLabel(s)}</span>
                    {s.status !== "error" && (
                      <span className="bar"><span style={{ width: `${Math.round(s.progress * 100)}%` }} /></span>
                    )}
                  </span>
                )}
                <span className="badges">
                  {s.status === "ready" && (s.stage === "align" || s.stage === "model") && <span className="badge" title={t("library.timingBadge")}>{stageLabel(s.stage)} {Math.round(s.progress * 100)}%</span>}
                  {s.status === "ready" && !s.lyrics_synced && <span className="badge warn" title={t("library.noSyncedLyrics")}>{s.lyrics_source ? t("library.textOnly") : t("library.noLyrics")}</span>}
                  {progress !== undefined && <span className="badge" title={t("library.savingBadge")}><Icon name="download" size={12} /> {Math.round(progress * 100)}%</span>}
                  {saved[s.id] && progress === undefined && <span className="badge ok" title={t("library.savedBadge")}><Icon name="device" size={12} /></span>}
                  {!!s.has_video && online && <span className="badge" title={t("library.videoBadge")}><Icon name="video" size={12} /></span>}
                </span>
              </button>
              <div className="card-body">
                <div className="card-text">
                  <div className="card-title" title={s.title}>{s.title}</div>
                  <div className="muted small" title={s.artist}>{s.artist} {s.duration ? `· ${fmtTime(s.duration)}` : ""}</div>
                  {s.status === "error" && <div className="err small" title={s.error}>{s.error}</div>}
                </div>
                <button className="icon-btn small" onClick={() => setMenu(menu === s.id ? null : s.id)} aria-label={t("common.more")}>⋯</button>
                {menu === s.id && current && (
                  <SongMenu
                    song={current}
                    online={online}
                    manage={manage}
                    isSaved={!!saved[s.id]}
                    isSaving={progress !== undefined}
                    onClose={() => setMenu(null)}
                    act={act}
                    askSinger={askSinger}
                    onLyrics={() => { setMenu(null); setEditing(s.id); }}
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>
      {editing && <LyricsEditor songId={editing} onClose={() => { setEditing(null); onChanged(); }} />}
    </div>
  );
}

interface MenuProps {
  song: Song;
  online: boolean;
  manage?: { models: Record<string, string> };
  isSaved: boolean;
  isSaving: boolean;
  onClose: () => void;
  act: (fn: () => Promise<unknown>) => Promise<void>;
  askSinger?: () => Promise<string | null>;
  onLyrics: () => void;
}

/** Dropdown on desktop, bottom sheet on phones (see styles.css). */
function SongMenu({ song: s, online, manage, isSaved, isSaving, onClose, act, askSinger, onLyrics }: MenuProps) {
  const ready = s.status === "ready";
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <>
      <div className="menu-back" onClick={onClose} />
      <div className="menu" onMouseLeave={onClose} role="menu">
        <div className="menu-head">
          <img src={s.cover} alt="" />
          <div className="grow">
            <div className="card-title">{s.title}</div>
            <div className="muted small">{s.artist}</div>
          </div>
        </div>
        {ready && online && askSinger && (
          <button onClick={() => act(async () => {
            const singer = await askSinger();
            if (singer !== null) await api.enqueue({ id: s.id }, singer);
          })}>
            <Icon name="queue" size={16} /> {t("library.addToQueue")}
          </button>
        )}
        {s.status === "error" && online && (
          <button onClick={() => act(() => api.retry(s.id, manage ? "admin" : "room"))}>
            <Icon name="refresh" size={16} /> {t("library.retry")}
          </button>
        )}
        {ready && offlineCapable && !manage && (isSaved ? (
          <button onClick={() => act(() => removeSong(s.id))}>
            <Icon name="trash" size={16} /> {t("library.removeFromDevice")}
          </button>
        ) : (
          <button onClick={() => act(() => saveSong(s.id))} disabled={!online || isSaving}>
            <Icon name="download" size={16} /> {isSaving ? t("library.savingOnDevice") : t("library.saveOnDevice")}
          </button>
        ))}
        {online && manage && (
          <>
            <button onClick={onLyrics}>
              <Icon name="edit" size={16} /> {t("library.lyrics")}
            </button>
            {ready && s.lyrics_source && (
              <button onClick={() => act(() => adminApi.alignLyrics(s.id))} disabled={!!s.stage}>
                <Icon name="refresh" size={16} /> {t("library.timeAgain")}
              </button>
            )}
            {Object.entries(manage.models).map(([m, label]) => (
              <button key={m} onClick={() => act(() => adminApi.reprocess(s.id, m))} title={label} disabled={!ready && s.status !== "error"}>
                <Icon name="refresh" size={16} /> {t("library.separateWith", { model: m })}{s.model === m ? ` (${t("library.current")})` : ""}
              </button>
            ))}
            {s.status === "error" && (
              <button onClick={() => act(() => adminApi.reprocess(s.id, undefined, true))}>
                <Icon name="refresh" size={16} /> {t("library.downloadAgain")}
              </button>
            )}
            <button className="danger" onClick={() => confirm(t("library.deleteConfirm", { title: s.title })) && act(() => adminApi.remove(s.id))}>
              <Icon name="trash" size={16} /> {t("common.delete")}
            </button>
          </>
        )}
        <button className="menu-cancel" onClick={onClose}>{t("common.cancel")}</button>
      </div>
    </>
  );
}
