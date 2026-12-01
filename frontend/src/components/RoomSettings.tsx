import { useState } from "react";
import { api, type Background, type BackgroundMode, type ConfigResponse, type Settings } from "../api";
import { errorText, t, type Key } from "../i18n";
import { DevicePanel, KeysPanel } from "./DevicePanel";
import { Icon } from "./Icon";

export const BG_LABEL: Record<BackgroundMode, Key> = {
  aurora: "bg.auroraLong",
  visualizer: "bg.visualizerLong",
  cover: "bg.coverLong",
  video: "bg.videoLong",
  custom: "bg.customLong",
};

interface Props {
  config: ConfigResponse;
  backgrounds: Background[];
  onSaved: (c: ConfigResponse) => void;
}

/** Stage settings of this room (they override the admin's defaults) and this device. */
export function RoomSettings({ config, backgrounds, onSaved }: Props) {
  const s = config.settings;
  const own = config.overrides;
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");

  const save = async (patch: Partial<Record<keyof Settings, unknown>>) => {
    setError("");
    try {
      onSaved(await api.saveRoomSettings(patch));
      setSaved(true);
      window.setTimeout(() => setSaved(false), 1200);
    } catch (e) {
      setError(errorText(e));
    }
  };

  /** "Default" button for a setting this room changed. */
  const reset = (key: keyof Settings) =>
    key in own ? (
      <button type="button" className="link-btn" onClick={() => save({ [key]: null })} title={t("roomSettings.resetHint")}>
        {t("roomSettings.reset")}
      </button>
    ) : null;

  return (
    <div className="page narrow">
      <div className="toolbar">
        <h2>{t("nav.settings")}</h2>
        {saved && <span className="pill ready">{t("common.saved")}</span>}
      </div>
      {error && <div className="alert">{error}</div>}

      <section className="panel">
        <h3>{t("roomSettings.title")}</h3>
        <p className="muted small">{t("roomSettings.text")}</p>
        <label className="field">
          <span>{t("settings.startVocals")} <b>{Math.round(s.default_vocals * 100)}%</b> {reset("default_vocals")}</span>
          <input type="range" min={0} max={1} step={0.05} defaultValue={s.default_vocals} key={`v${s.default_vocals}`}
            onPointerUp={(e) => save({ default_vocals: Number((e.target as HTMLInputElement).value) })}
            onKeyUp={(e) => save({ default_vocals: Number((e.target as HTMLInputElement).value) })} />
        </label>
        <label className="field">
          <span>{t("settings.background")} {reset("default_background")}</span>
          <select value={s.default_background} onChange={(e) => save({ default_background: e.target.value as BackgroundMode })}>
            {config.backgrounds.map((b) => <option key={b} value={b}>{t(BG_LABEL[b])}</option>)}
          </select>
        </label>
        {backgrounds.length > 0 && (
          <div className="field">
            <span>{t("settings.ownBackground")} {reset("custom_background")}</span>
            <div className="bglist">
              {backgrounds.map((b) => (
                <div key={b.name} className={`bgthumb ${s.custom_background === b.name ? "on" : ""}`}>
                  <button onClick={() => save({ custom_background: b.name })} title={b.name}>
                    {b.kind === "video" ? <video src={b.url} muted /> : <img src={b.url} alt="" />}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
        <label className="field">
          <span>{t("settings.lyricsSize")} <b>{Math.round(s.lyrics_font_scale * 100)}%</b> {reset("lyrics_font_scale")}</span>
          <input type="range" min={0.6} max={1.6} step={0.05} defaultValue={s.lyrics_font_scale} key={`l${s.lyrics_font_scale}`}
            onPointerUp={(e) => save({ lyrics_font_scale: Number((e.target as HTMLInputElement).value) })} />
        </label>
        <label className="check">
          <input type="checkbox" checked={s.auto_advance} onChange={(e) => save({ auto_advance: e.target.checked })} />
          <span>{t("settings.autoAdvance")} {reset("auto_advance")}</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={s.preload_next} onChange={(e) => save({ preload_next: e.target.checked })} />
          <span>{t("settings.preload")} {reset("preload_next")}</span>
        </label>
        <label className="field inline">
          <span>{t("settings.countdown")}</span>
          <input type="number" min={0} max={30} value={s.countdown_seconds} onChange={(e) => save({ countdown_seconds: Number(e.target.value) })} />
          <span className="muted">{t("settings.seconds")}</span>
          {reset("countdown_seconds")}
        </label>
      </section>

      <DevicePanel />
      <KeysPanel />
      <p className="muted small center-note"><Icon name="shield" size={14} /> {t("roomSettings.adminNote")}</p>
    </div>
  );
}
