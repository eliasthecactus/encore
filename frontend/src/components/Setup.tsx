import { useState } from "react";
import { adminApi } from "../api";
import { errorText, t } from "../i18n";
import { Icon } from "./Icon";

const MIN = 8;

/** First visit: choose the admin password. Also used by /admin when none is set yet. */
export function Setup({ onDone }: { onDone: (token: string) => void }) {
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const mismatch = again.length > 0 && pw !== again;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pw.length < MIN || pw !== again || busy) return;
    setBusy(true);
    setError("");
    try {
      onDone((await adminApi.setup(pw)).token);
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
        <h2>{t("setup.title")}</h2>
        <p className="muted">{t("setup.text")}</p>
        <label className="field">
          <span>{t("setup.password")}</span>
          <input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus />
          {pw.length > 0 && pw.length < MIN && <span className="muted small">{t("setup.tooShort", { n: MIN })}</span>}
        </label>
        <label className="field">
          <span>{t("setup.repeat")}</span>
          <input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
          {mismatch && <span className="err small">{t("setup.mismatch")}</span>}
        </label>
        <p className="muted small">{t("setup.resetHint")}</p>
        {error && <div className="alert">{error}</div>}
        <button className="btn primary big" type="submit" disabled={pw.length < MIN || pw !== again || busy}>
          {busy ? <span className="spinner" /> : <Icon name="check" />} {t("setup.save")}
        </button>
      </form>
    </div>
  );
}
