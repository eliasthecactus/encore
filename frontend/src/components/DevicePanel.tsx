import { useEffect, useState } from "react";
import { fmtBytes } from "../api";
import { t, tn } from "../i18n";
import { offlineCapable, removeAll, useInstall, useSaved } from "../offline";
import { Icon } from "./Icon";

/** Install as an app and songs saved on this device. Everything here is per device. */
export function DevicePanel() {
  const { canPrompt, installed, ios, install } = useInstall();
  const saved = useSaved();
  const [quota, setQuota] = useState<{ usage: number; quota: number } | null>(null);
  const list = Object.values(saved);
  const bytes = list.reduce((n, s) => n + s.bytes, 0);

  useEffect(() => {
    navigator.storage?.estimate?.().then((e) => setQuota({ usage: e.usage ?? 0, quota: e.quota ?? 0 })).catch(() => {});
  }, [list.length]);

  return (
    <section className="panel">
      <h3>{t("device.title")}</h3>
      <div className="row between">
        <div className="grow">
          <div>{t("device.app")}</div>
          <div className="muted small">
            {installed
              ? t("device.installed")
              : canPrompt
                ? t("device.canInstall")
                : !offlineCapable
                  ? t("device.needsHttps")
                  : ios
                    ? t("device.ios")
                    : t("device.menu")}
          </div>
        </div>
        {canPrompt && !installed && (
          <button className="btn primary" onClick={() => void install()}><Icon name="install" size={16} /> {t("device.install")}</button>
        )}
      </div>
      {offlineCapable && (
        <div className="row between">
          <div className="grow">
            <div>{t("device.saved")}</div>
            <div className="muted small">
              {list.length ? tn("device.savedCount", list.length, { size: fmtBytes(bytes) }) : t("device.savedNone")}
              {quota && quota.quota > 0 ? ` ${t("device.quota", { used: fmtBytes(quota.usage), total: fmtBytes(quota.quota) })}` : ""}
            </div>
          </div>
          {list.length > 0 && (
            <button className="btn" onClick={() => confirm(t("device.removeAllConfirm")) && void removeAll()}>
              <Icon name="trash" size={16} /> {t("device.removeAll")}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/** Keyboard shortcuts on the stage. */
export function KeysPanel() {
  return (
    <section className="panel">
      <h3>{t("keys.title")}</h3>
      <dl className="kv keys">
        <dt>{t("keys.space")}</dt><dd>{t("keys.playPause")}</dd>
        <dt>← →</dt><dd>{t("keys.seek")}</dd>
        <dt>↑ ↓</dt><dd>{t("keys.vocals")}</dd>
        <dt>[ ]</dt><dd>{t("keys.timing")}</dd>
        <dt>B</dt><dd>{t("keys.background")}</dd>
        <dt>N</dt><dd>{t("keys.next")}</dd>
        <dt>F</dt><dd>{t("keys.fullscreen")}</dd>
      </dl>
    </section>
  );
}
