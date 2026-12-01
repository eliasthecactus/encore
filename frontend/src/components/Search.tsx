import { useEffect, useRef, useState } from "react";
import { api, fmtTime, statusLabel, type SearchResult, type Song } from "../api";
import { errorText, t } from "../i18n";
import { Icon } from "./Icon";

interface Props {
  online: boolean;
  songs: Song[];
  onPlay?: (id: string) => void;
  onChanged: () => void;
  askSinger?: () => Promise<string | null>;
  /** /admin: only add songs to the library */
  admin?: boolean;
}

export function Search({ songs, online, onPlay, onChanged, askSinger, admin }: Props) {
  const as = admin ? "admin" : "room";
  const [q, setQ] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  useEffect(() => input.current?.focus(), []);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setResults([]);
      return;
    }
    const id = window.setTimeout(async () => {
      const n = ++seq.current;
      setBusy(true);
      setError("");
      try {
        const r = await api.search(term, as);
        if (n === seq.current) setResults(r);
      } catch (e) {
        if (n === seq.current) setError(errorText(e));
      } finally {
        if (n === seq.current) setBusy(false);
      }
    }, 450);
    return () => window.clearTimeout(id);
  }, [q]);

  const byId = new Map(songs.map((s) => [s.id, s]));

  const add = async (r: SearchResult, queue: boolean) => {
    let singer: string | undefined;
    if (queue && askSinger) {
      const s = await askSinger();
      if (s === null) return;
      singer = s;
    }
    try {
      const { thumb: _thumb, status: _status, ...meta } = r;
      await api.add({ ...meta, singer }, as);
      onChanged();
    } catch (e) {
      setError(errorText(e));
    }
  };

  if (!online) {
    return (
      <div className="page center">
        <div className="empty">
          <Icon name="cloudOff" size={40} />
          <h2>{t("search.offlineTitle")}</h2>
          <p className="muted">{t("search.offlineText")}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="searchbar">
        <Icon name="search" />
        <input
          ref={input}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t("search.placeholder")}
          spellCheck={false}
        />
        {busy && <span className="spinner" />}
      </div>
      {error && <div className="alert">{error}</div>}
      {!q && (
        <div className="hint">
          {t("search.hint")}
        </div>
      )}
      <div className="results">
        {results.map((r) => {
          const lib = byId.get(r.id);
          return (
            <div className="result" key={r.id}>
              <img src={r.thumb} alt="" loading="lazy" />
              <div className="result-text">
                <div className="result-title">{r.title}</div>
                <div className="muted">
                  {r.artist}
                  {r.album ? ` · ${r.album}` : ""}
                  {r.duration ? ` · ${fmtTime(r.duration)}` : ""}
                </div>
                {lib && lib.status !== "ready" && (
                  <div className={`pill ${lib.status}`}>{statusLabel(lib)}</div>
                )}
              </div>
              <div className="result-actions">
                {lib?.status === "ready" ? (
                  onPlay ? (
                    <button className="btn primary" onClick={() => onPlay(r.id)}>
                      <Icon name="play" size={16} /> {t("search.sing")}
                    </button>
                  ) : (
                    <span className="pill ready">{t("search.inLibrary")}</span>
                  )
                ) : !lib ? (
                  <button className="btn" onClick={() => add(r, false)} title={t("search.addHint")}>
                    <Icon name="plus" size={16} /> {t("search.add")}
                  </button>
                ) : lib.status === "error" ? (
                  <button className="btn" onClick={() => add(r, false)}>
                    <Icon name="refresh" size={16} /> {t("common.retry")}
                  </button>
                ) : null}
                {askSinger && (
                  <button className="btn ghost" onClick={() => add(r, true)} title={t("search.queueHint")}>
                    <Icon name="queue" size={16} /> {t("search.queue")}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
