import { useCallback, useEffect, useState } from "react";
import { adminApi, api, session, type AdminConfig, type ApiError, type Background, type Song, type StatusInfo } from "../api";
import { Icon } from "../components/Icon";
import { Library } from "../components/Library";
import { Search } from "../components/Search";
import { Setup } from "../components/Setup";
import { errorText, t, type Key } from "../i18n";
import { useOnline } from "../offline";
import { AdminRooms } from "./AdminRooms";
import { AdminSettings } from "./AdminSettings";
import { AdminSystem } from "./AdminSystem";

type View = "rooms" | "library" | "search" | "settings" | "system";
const VIEWS: { id: View; label: Key; icon: string }[] = [
  { id: "rooms", label: "admin.rooms", icon: "users" },
  { id: "library", label: "nav.library", icon: "library" },
  { id: "settings", label: "nav.settings", icon: "settings" },
  { id: "system", label: "admin.system", icon: "shield" },
];

function viewFromHash(): View {
  const v = location.hash.replace(/^#\/?/, "").split("/")[0] as View;
  return [...VIEWS.map((x) => x.id), "search"].includes(v) ? v : "rooms";
}

/** /admin: sign in with the admin password, then rooms, library, settings and system. */
export function AdminApp() {
  const [status, setStatus] = useState<StatusInfo | null>(null);
  const [failed, setFailed] = useState(false);
  const [signedIn, setSignedIn] = useState<boolean | null>(null);

  const check = useCallback(async () => {
    setFailed(false);
    try {
      const s = await api.status();
      setStatus(s);
      if (!s.configured || !session.admin()) {
        setSignedIn(false);
        return;
      }
      await adminApi.check();
      setSignedIn(true);
    } catch (e) {
      if ((e as ApiError).status === 401) {
        session.setAdmin(null);
        setSignedIn(false);
      } else setFailed(true);
    }
  }, []);
  useEffect(() => void check(), [check]);

  const signIn = (token: string) => {
    session.setAdmin(token);
    void check();
  };

  if (failed) {
    return (
      <div className="boot">
        <div className="hero-word small">encore</div>
        <div className="boot-msg">
          <p className="muted">{t("boot.unreachable")}</p>
          <button className="btn primary" onClick={check}><Icon name="refresh" size={16} /> {t("common.retry")}</button>
        </div>
      </div>
    );
  }
  if (!status || signedIn === null) return <div className="boot"><div className="hero-word small">encore</div></div>;
  if (!status.configured) return <Setup onDone={signIn} />;
  if (!signedIn) return <Login onDone={signIn} env={status.env_password} />;
  return <Admin onSignOut={() => { session.setAdmin(null); setSignedIn(false); }} />;
}

function Login({ onDone, env }: { onDone: (token: string) => void; env: boolean }) {
  const [pw, setPw] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pw || busy) return;
    setBusy(true);
    setError("");
    try {
      onDone((await adminApi.login(pw)).token);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <div className="guest join-screen">
      <form className="join-card" onSubmit={submit}>
        <img src="/favicon.svg" alt="" width={56} height={56} />
        <div className="hero-word small">encore</div>
        <h2>{t("admin.loginTitle")}</h2>
        <label className="field">
          <span>{t("admin.password")}</span>
          <input type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus />
        </label>
        {error && <div className="alert">{error}</div>}
        <button className="btn primary big" type="submit" disabled={!pw || busy}>
          {busy ? <span className="spinner" /> : <Icon name="key" />} {t("admin.signIn")}
        </button>
        <p className="muted small">{env ? t("admin.forgotEnv") : t("admin.forgot")}</p>
        <code className="cmd">docker exec encore python -m encore.admin reset</code>
        <a className="muted small" href="/">{t("admin.backToEncore")}</a>
      </form>
    </div>
  );
}

function Admin({ onSignOut }: { onSignOut: () => void }) {
  const [view, setView] = useState<View>(viewFromHash);
  const [songs, setSongs] = useState<Song[]>([]);
  const [config, setConfig] = useState<AdminConfig | null>(null);
  const [backgrounds, setBackgrounds] = useState<Background[]>([]);
  const [error, setError] = useState("");
  const online = useOnline();

  const go = useCallback((v: View) => {
    location.hash = `/${v}`;
    setView(v);
  }, []);
  useEffect(() => {
    const onHash = () => setView(viewFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const fail = useCallback((e: unknown) => {
    if ((e as ApiError).status === 401) onSignOut();
    else setError(errorText(e));
  }, [onSignOut]);
  const refreshSongs = useCallback(() => api.songs("admin").then(setSongs, fail), [fail]);
  const refreshBackgrounds = useCallback(() => api.backgrounds("admin").then(setBackgrounds, fail), [fail]);
  useEffect(() => {
    adminApi.config().then(setConfig, fail);
    void refreshSongs();
    void refreshBackgrounds();
  }, [fail, refreshSongs, refreshBackgrounds]);

  const busy = songs.some((s) => (s.status !== "ready" && s.status !== "error") || (s.status === "ready" && !!s.stage));
  useEffect(() => {
    if (view !== "library" && view !== "search") return;
    const id = window.setInterval(refreshSongs, busy ? 1500 : 5000);
    return () => window.clearInterval(id);
  }, [refreshSongs, busy, view]);

  const working = songs.filter((s) => s.status !== "ready" && s.status !== "error").length;

  return (
    <div className="app">
      <nav className="nav">
        <a className="logo" href="/admin">
          <img className="logo-mark" src="/favicon.svg" alt="" width={28} height={28} />
          encore <span className="logo-tag">{t("admin.tag")}</span>
        </a>
        <div className="tabs">
          {VIEWS.map((v) => (
            <button key={v.id} className={`tab ${view === v.id || (v.id === "library" && view === "search") ? "on" : ""}`} onClick={() => go(v.id)}>
              <Icon name={v.icon} size={18} />
              <span>{t(v.label)}</span>
              {v.id === "library" && working > 0 && <span className="count work">{working}</span>}
            </button>
          ))}
        </div>
        <div className="nav-end">
          <a className="btn ghost" href="/"><Icon name="stage" size={16} /> <span>{t("admin.openEncore")}</span></a>
        </div>
      </nav>
      <main className="main">
        {error && <div className="alert floating" onClick={() => setError("")}>{error}</div>}
        {view === "rooms" && <AdminRooms onAuthFail={fail} />}
        {view === "library" && (
          <Library songs={songs} online={online} onChanged={refreshSongs} onSearch={() => go("search")} manage={{ models: config?.models ?? {} }} />
        )}
        {view === "search" && (
          <div className="page">
            <button className="btn ghost back" onClick={() => go("library")}><Icon name="back" size={16} /> {t("nav.library")}</button>
            <Search songs={songs} online={online} onChanged={refreshSongs} admin />
          </div>
        )}
        {view === "settings" && config && (
          <AdminSettings config={config} backgrounds={backgrounds} onSaved={setConfig} onBackgrounds={refreshBackgrounds} />
        )}
        {view === "system" && <AdminSystem onSignOut={onSignOut} />}
      </main>
    </div>
  );
}
