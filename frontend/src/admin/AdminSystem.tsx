import { useEffect, useState } from "react";
import { adminApi, fmtBytes, session, type SystemInfo } from "../api";
import { Icon } from "../components/Icon";
import { errorText, t } from "../i18n";

/** Versions, storage, and the admin password. */
export function AdminSystem({ onSignOut }: { onSignOut: () => void }) {
  const [sys, setSys] = useState<SystemInfo | null>(null);
  const [current, setCurrent] = useState("");
  const [pw, setPw] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    adminApi.system().then(setSys).catch(() => {});
  }, []);

  const change = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg("");
    try {
      const r = await adminApi.changePassword(current, pw);
      session.setAdmin(r.token);
      setCurrent("");
      setPw("");
      setMsg(t("admin.passwordChanged"));
    } catch (err) {
      setMsg(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page narrow">
      <div className="toolbar"><h2>{t("admin.system")}</h2></div>
      {sys && (
        <section className="panel">
          <dl className="kv">
            <dt>Encore</dt><dd>{sys.version}</dd>
            <dt>yt-dlp</dt><dd>{sys.yt_dlp}</dd>
            <dt>{t("system.device")}</dt><dd>{sys.device.toUpperCase()}</dd>
            <dt>{t("system.librarySize")}</dt><dd>{fmtBytes(sys.library_bytes)}</dd>
            <dt>{t("system.freeDisk")}</dt><dd>{fmtBytes(sys.disk_free_bytes)}</dd>
            <dt>{t("system.cookies")}</dt><dd>{sys.cookies ? t("system.cookiesFound") : t("system.cookiesNone")}</dd>
          </dl>
        </section>
      )}

      <section className="panel">
        <h3>{t("admin.passwordTitle")}</h3>
        {sys?.env_password ? (
          <p className="muted small">{t("admin.passwordFromEnv")}</p>
        ) : (
          <form className="col" onSubmit={change}>
            <label className="field">
              <span>{t("admin.currentPassword")}</span>
              <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
            </label>
            <label className="field">
              <span>{t("admin.newPassword")}</span>
              <input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
            </label>
            <div className="row">
              <button className="btn" type="submit" disabled={busy || !current || pw.length < 8}><Icon name="key" size={16} /> {t("admin.changePassword")}</button>
              {msg && <span className="muted small">{msg}</span>}
            </div>
          </form>
        )}
        <p className="muted small">{t("admin.resetHelp")}</p>
        <code className="cmd">docker exec encore python -m encore.admin reset</code>
        <div className="row">
          <button className="btn ghost" onClick={onSignOut}><Icon name="logout" size={16} /> {t("admin.signOut")}</button>
        </div>
      </section>
    </div>
  );
}
