import { useEffect, useState } from "react";
import { adminApi, api, type SongDetail } from "../api";
import { errorText, t } from "../i18n";
import { Icon } from "./Icon";

export function LyricsEditor({ songId, onClose }: { songId: string; onClose: () => void }) {
  const [song, setSong] = useState<SongDetail | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    api.song(songId, "admin").then((s) => {
      setSong(s);
      setText(s.lyrics_raw);
    });
  }, [songId]);

  const run = async (fn: () => Promise<SongDetail>, done: string) => {
    setBusy(true);
    setMsg("");
    try {
      const s = await fn();
      setSong(s);
      setText(s.lyrics_raw);
      setMsg(done);
    } catch (e) {
      setMsg(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h3>{song?.title ?? t("library.lyrics")}</h3>
            <div className="muted small">
              {song ? `${song.lyrics_raw_synced ? t("lyrics.synced") : t("lyrics.notSynced")} · ${t("lyrics.source", { source: song.lyrics_source || t("lyrics.sourceNone") })} · ${timingLabel(song)}` : t("common.loading")}
            </div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label={t("common.close")}><Icon name="x" /></button>
        </div>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          spellCheck={false}
          placeholder={t("lyrics.placeholder")}
        />
        <div className="muted small">
          {t("lyrics.help")}
        </div>
        <div className="row end">
          {msg && <span className="muted small grow">{msg}</span>}
          <button className="btn" disabled={busy || !song?.lyrics_raw} onClick={() => run(async () => { await adminApi.alignLyrics(songId); return api.song(songId, "admin"); }, t("lyrics.timingQueued"))}>
            <Icon name="refresh" size={16} /> {t("lyrics.timeWords")}
          </button>
          <button className="btn" disabled={busy} onClick={() => run(() => adminApi.refetchLyrics(songId), t("lyrics.searchedAgain"))}>
            <Icon name="refresh" size={16} /> {t("lyrics.searchAgain")}
          </button>
          <button className="btn primary" disabled={busy} onClick={() => run(() => adminApi.setLyrics(songId, text), t("common.saved"))}>
            <Icon name="check" size={16} /> {t("common.save")}
          </button>
        </div>
      </div>
    </div>
  );
}

function timingLabel(s: SongDetail): string {
  if (s.stage === "align" || s.stage === "model") return t("lyrics.timingRunning");
  const tm = s.lyrics_timing;
  if (!tm) return t("lyrics.noTiming");
  if (!tm.aligned) return tm.offset ? t("lyrics.shifted", { s: `${tm.offset > 0 ? "+" : ""}${tm.offset.toFixed(2)}` }) : t("lyrics.noMatch");
  return t("lyrics.timedLines", { n: tm.aligned, total: tm.total });
}
