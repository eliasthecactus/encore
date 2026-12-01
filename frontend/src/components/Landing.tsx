import { useEffect, useRef, useState } from "react";
import { session, store, stored, type RoomSession, type StatusInfo } from "../api";
import { errorText, t } from "../i18n";
import { enterRoom, formatCode, roomApi } from "../room";
import { Icon } from "./Icon";
import { QrScanner } from "./QrScanner";

interface Props {
  status: StatusInfo;
  notice: string;
  initialCode: string;
  onEntered: (s: RoomSession) => void;
}

/** Start screen: join a room with its code (typed or scanned), or start a new one on this screen. */
export function Landing({ status, notice, initialCode, onEntered }: Props) {
  const [code, setCode] = useState(() => formatCode(initialCode));
  const [name, setName] = useState(() => stored<string>("encore.guest-name") ?? "");
  const [joinError, setJoinError] = useState("");
  const [joining, setJoining] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [roomName, setRoomName] = useState("");
  const [password, setPassword] = useState("");
  const [createError, setCreateError] = useState("");
  const [creating, setCreating] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const codeInput = useRef<HTMLInputElement>(null);
  const isAdmin = !!session.admin();
  const creation = isAdmin ? "open" : status.room_creation;

  useEffect(() => {
    if (initialCode.length === 6) nameInput.current?.focus();
  }, [initialCode]);

  const digits = code.replace(/\D/g, "");
  const join = async (e?: React.FormEvent, codeOverride?: string) => {
    e?.preventDefault();
    const c = codeOverride ?? digits;
    if (c.length !== 6 || !name.trim() || joining) return;
    setJoining(true);
    setJoinError("");
    try {
      const r = await roomApi.join(c, name.trim());
      store("encore.guest-name", r.member.name);
      onEntered(enterRoom(r));
    } catch (err) {
      setJoinError(errorText(err));
      setJoining(false);
    }
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating) return;
    setCreating(true);
    setCreateError("");
    try {
      onEntered(enterRoom(await roomApi.create(roomName.trim(), password)));
    } catch (err) {
      setCreateError(errorText(err));
      setCreating(false);
    }
  };

  const scanned = (c: string) => {
    setScanning(false);
    setCode(formatCode(c));
    if (name.trim()) void join(undefined, c);
    else window.setTimeout(() => nameInput.current?.focus(), 50);
  };

  return (
    <div className="guest join-screen">
      <div className="landing">
        <header className="landing-head">
          <img src="/favicon.svg" alt="" width={56} height={56} />
          <div className="hero-word small">encore</div>
          <p className="muted">{t("landing.tagline")}</p>
        </header>
        {notice && <div className="alert">{notice}</div>}

        <div className="landing-cards">
          <form className="landing-card" onSubmit={join}>
            <h2><Icon name="users" /> {t("landing.joinTitle")}</h2>
            <p className="muted small">{t("landing.joinText")}</p>
            <label className="field">
              <span>{t("landing.code")}</span>
              <div className="code-row">
                <input
                  ref={codeInput}
                  className="code-input"
                  value={code}
                  onChange={(e) => setCode(formatCode(e.target.value))}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="123 456"
                  maxLength={7}
                  aria-label={t("landing.codeLabel")}
                />
                <button type="button" className="btn scan-btn" onClick={() => setScanning(true)} title={t("landing.scan")}>
                  <Icon name="camera" size={22} />
                  <span>{t("landing.scanShort")}</span>
                </button>
              </div>
            </label>
            <label className="field">
              <span>{t("landing.yourName")}</span>
              <input ref={nameInput} value={name} onChange={(e) => setName(e.target.value)} maxLength={24} placeholder={t("landing.namePlaceholder")} autoComplete="nickname" />
            </label>
            {joinError && <div className="alert">{joinError}</div>}
            <button className="btn primary big" type="submit" disabled={digits.length !== 6 || !name.trim() || joining}>
              {joining ? <span className="spinner" /> : <Icon name="users" />} {t("landing.join")}
            </button>
          </form>

          <form className="landing-card" onSubmit={create}>
            <h2><Icon name="stage" /> {t("landing.createTitle")}</h2>
            {creation === "off" ? (
              <p className="muted">{t("landing.createOff")}</p>
            ) : (
              <>
                <p className="muted small">{t("landing.createText")}</p>
                <label className="field">
                  <span>{t("landing.roomName")}</span>
                  <input value={roomName} onChange={(e) => setRoomName(e.target.value)} maxLength={40} placeholder={t("landing.roomNamePlaceholder")} />
                </label>
                {creation === "password" && (
                  <label className="field">
                    <span>{t("landing.roomPassword")}</span>
                    <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
                  </label>
                )}
                {createError && <div className="alert">{createError}</div>}
                <button className="btn big" type="submit" disabled={creating || (creation === "password" && !password)}>
                  {creating ? <span className="spinner" /> : <Icon name="plus" />} {t("landing.create")}
                </button>
              </>
            )}
          </form>
        </div>

        <footer className="landing-foot">
          <a href="/admin"><Icon name="settings" size={16} /> {t("landing.admin")}</a>
          <span className="muted small">Encore {status.version}</span>
        </footer>
      </div>
      {scanning && <QrScanner onCode={scanned} onClose={() => setScanning(false)} />}
    </div>
  );
}
