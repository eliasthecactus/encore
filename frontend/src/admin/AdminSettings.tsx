import { useRef, useState } from "react";
import { adminApi, type AdminConfig, type Background, type BackgroundMode, type RoomCreation, type Settings } from "../api";
import { Icon } from "../components/Icon";
import { BG_LABEL } from "../components/RoomSettings";
import { errorText, t, tn } from "../i18n";

interface Props {
  config: AdminConfig;
  backgrounds: Background[];
  onSaved: (c: AdminConfig) => void;
  onBackgrounds: () => void;
}

/** Settings for all of Encore. Rooms can override the stage settings for themselves. */
export function AdminSettings({ config, backgrounds, onSaved, onBackgrounds }: Props) {
  const s = config.settings;
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const [aligning, setAligning] = useState(false);
  const [alignMsg, setAlignMsg] = useState("");
  const [roomPw, setRoomPw] = useState("");

  const done = (c: AdminConfig) => {
    onSaved(c);
    setSaved(true);
    window.setTimeout(() => setSaved(false), 1200);
  };

  const save = async (patch: Partial<Settings>) => {
    setError("");
    try {
      done(await adminApi.saveConfig(patch));
    } catch (e) {
      setError(errorText(e));
    }
  };

  const saveRoomPassword = async (pw: string | null) => {
    setError("");
    try {
      done(await adminApi.roomPassword(pw));
      setRoomPw("");
    } catch (e) {
      setError(errorText(e));
    }
  };

  const alignAll = async () => {
    setAligning(true);
    try {
      const r = await adminApi.alignAll();
      setAlignMsg(r.queued ? tn("settings.alignQueued", r.queued) : t("settings.alignNone"));
    } catch (e) {
      setAlignMsg(errorText(e));
    } finally {
      setAligning(false);
    }
  };

  const upload = async (f: File | undefined) => {
    if (!f) return;
    try {
      const r = await adminApi.uploadBackground(f);
      onBackgrounds();
      await save({ custom_background: r.name, default_background: "custom" });
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <div className="page narrow">
      <div className="toolbar">
        <h2>{t("nav.settings")}</h2>
        {saved && <span className="pill ready">{t("common.saved")}</span>}
      </div>
      {error && <div className="alert">{error}</div>}

      <section className="panel">
        <h3>{t("admin.roomsPanel")}</h3>
        <label className="field">
          <span>{t("admin.creation")}</span>
          <select value={s.room_creation} onChange={(e) => save({ room_creation: e.target.value as RoomCreation })}>
            <option value="open">{t("admin.creationOpen")}</option>
            <option value="password">{t("admin.creationPassword")}</option>
            <option value="off">{t("admin.creationOff")}</option>
          </select>
        </label>
        {s.room_creation === "password" && (
          <form
            className="field"
            onSubmit={(e) => {
              e.preventDefault();
              if (roomPw.length >= 4) void saveRoomPassword(roomPw);
            }}
          >
            <span>{t("admin.roomPassword")} <b>{config.room_password ? t("admin.roomPasswordSet") : t("admin.roomPasswordUnset")}</b></span>
            <div className="row">
              <input type="password" value={roomPw} onChange={(e) => setRoomPw(e.target.value)} placeholder={t("admin.roomPasswordPlaceholder")} autoComplete="new-password" className="grow" />
              <button className="btn" type="submit" disabled={roomPw.length < 4}><Icon name="key" size={16} /> {t("common.save")}</button>
              {config.room_password && (
                <button className="btn ghost" type="button" onClick={() => saveRoomPassword(null)}>{t("admin.roomPasswordRemove")}</button>
              )}
            </div>
            {!config.room_password && <span className="muted small">{t("admin.roomPasswordMissing")}</span>}
          </form>
        )}
        <p className="muted small">{t("admin.roomsNote")}</p>
      </section>

      <section className="panel">
        <h3>{t("admin.stageDefaults")}</h3>
        <p className="muted small">{t("admin.stageDefaultsText")}</p>
        <label className="field">
          <span>{t("settings.startVocals")} <b>{Math.round(s.default_vocals * 100)}%</b></span>
          <input type="range" min={0} max={1} step={0.05} defaultValue={s.default_vocals}
            onPointerUp={(e) => save({ default_vocals: Number((e.target as HTMLInputElement).value) })}
            onKeyUp={(e) => save({ default_vocals: Number((e.target as HTMLInputElement).value) })} />
        </label>
        <label className="field">
          <span>{t("settings.background")}</span>
          <select value={s.default_background} onChange={(e) => save({ default_background: e.target.value as BackgroundMode })}>
            {config.backgrounds.map((b) => <option key={b} value={b}>{t(BG_LABEL[b])}</option>)}
          </select>
        </label>
        <label className="field">
          <span>{t("settings.lyricsSize")} <b>{Math.round(s.lyrics_font_scale * 100)}%</b></span>
          <input type="range" min={0.6} max={1.6} step={0.05} defaultValue={s.lyrics_font_scale}
            onPointerUp={(e) => save({ lyrics_font_scale: Number((e.target as HTMLInputElement).value) })} />
        </label>
        <label className="check">
          <input type="checkbox" checked={s.auto_advance} onChange={(e) => save({ auto_advance: e.target.checked })} />
          <span>{t("settings.autoAdvance")}</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={s.preload_next} onChange={(e) => save({ preload_next: e.target.checked })} />
          <span>{t("settings.preload")}</span>
        </label>
        <label className="field inline">
          <span>{t("settings.countdown")}</span>
          <input type="number" min={0} max={30} value={s.countdown_seconds} onChange={(e) => save({ countdown_seconds: Number(e.target.value) })} />
          <span className="muted">{t("settings.seconds")}</span>
        </label>
      </section>

      <section className="panel">
        <h3>{t("settings.backgroundsTitle")}</h3>
        <p className="muted small">{t("settings.backgroundsText")}</p>
        <div className="bglist">
          {backgrounds.map((b) => (
            <div key={b.name} className={`bgthumb ${s.custom_background === b.name ? "on" : ""}`}>
              <button onClick={() => save({ custom_background: b.name })} title={b.name}>
                {b.kind === "video" ? <video src={b.url} muted /> : <img src={b.url} alt="" />}
              </button>
              <button className="icon-btn small del" onClick={async () => { await adminApi.deleteBackground(b.name).catch(() => {}); onBackgrounds(); }} aria-label={t("common.delete")}>
                <Icon name="x" size={14} />
              </button>
            </div>
          ))}
          <button className="bgthumb add" onClick={() => file.current?.click()}>
            <Icon name="upload" />
            <span className="small">{t("settings.upload")}</span>
          </button>
          <input ref={file} type="file" accept="image/*,video/mp4,video/webm,video/quicktime" hidden onChange={(e) => upload(e.target.files?.[0])} />
        </div>
      </section>

      <section className="panel">
        <h3>{t("settings.processing")}</h3>
        <label className="field">
          <span>{t("settings.model")}</span>
          <select value={s.model} onChange={(e) => save({ model: e.target.value })}>
            {Object.keys(config.models).map((k) => <option key={k} value={k}>{k}: {modelLabel(k, config.models[k])}</option>)}
          </select>
        </label>
        <label className="field">
          <span>{t("settings.device")}</span>
          <select value={s.device} onChange={(e) => save({ device: e.target.value })}>
            <option value="auto">{t("settings.deviceAuto")}</option>
            <option value="cpu">CPU</option>
            <option value="cuda">{t("settings.deviceCuda")}</option>
          </select>
        </label>
        <label className="field">
          <span>{t("settings.stemFormat")}</span>
          <select value={s.stem_format} onChange={(e) => save({ stem_format: e.target.value as Settings["stem_format"] })}>
            <option value="aac">{t("settings.aac")}</option>
            <option value="mp3">MP3</option>
          </select>
        </label>
        <label className="field">
          <span>{t("settings.stemQuality")}</span>
          <select value={s.stem_bitrate} onChange={(e) => save({ stem_bitrate: Number(e.target.value) })}>
            {[96, 128, 160, 192, 256, 320].map((b) => (
              <option key={b} value={b}>{b} kbps{b === 160 ? ` (${t("settings.recommended")})` : ""}</option>
            ))}
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={s.mono_vocals} onChange={(e) => save({ mono_vocals: e.target.checked })} />
          <span>{t("settings.monoVocals")}</span>
        </label>
        <p className="muted small">{t("settings.formatNote")}</p>
        <label className="check">
          <input type="checkbox" checked={s.download_video} onChange={(e) => save({ download_video: e.target.checked })} />
          <span>{t("settings.downloadVideo")}</span>
        </label>
        <label className="field">
          <span>{t("settings.videoResolution")}</span>
          <select value={s.video_max_height} onChange={(e) => save({ video_max_height: Number(e.target.value) })}>
            {[360, 480, 720, 1080].map((h) => <option key={h} value={h}>{h}p</option>)}
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={s.align_lyrics} onChange={(e) => save({ align_lyrics: e.target.checked })} />
          <span>{t("settings.alignLyrics")}</span>
        </label>
        <div className="row">
          <button className="btn" disabled={!s.align_lyrics || aligning} onClick={alignAll}>
            <Icon name="refresh" size={16} /> {t("settings.alignAll")}
          </button>
          {alignMsg && <span className="muted small">{alignMsg}</span>}
        </div>
        <label className="field">
          <span>{t("settings.lyricsSources")}</span>
          <select value={s.lyrics_sources.join(",")} onChange={(e) => save({ lyrics_sources: e.target.value.split(",") })}>
            <option value="lrclib,ytmusic">{t("settings.sourcesLrclibFirst")}</option>
            <option value="ytmusic,lrclib">{t("settings.sourcesYtmFirst")}</option>
            <option value="lrclib">{t("settings.sourcesLrclib")}</option>
            <option value="ytmusic">{t("settings.sourcesYtm")}</option>
          </select>
        </label>
      </section>
    </div>
  );
}

function modelLabel(key: string, fallback: string): string {
  const keys: Record<string, "model.htdemucs" | "model.htdemucs_ft" | "model.mdx_extra"> = {
    htdemucs: "model.htdemucs", htdemucs_ft: "model.htdemucs_ft", mdx_extra: "model.mdx_extra",
  };
  return keys[key] ? t(keys[key]) : fallback;
}
