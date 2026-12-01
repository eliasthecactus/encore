import { useCallback, useEffect, useState } from "react";
import { api, session, type RoomSession, type StatusInfo } from "./api";
import { App } from "./App";
import { Icon } from "./components/Icon";
import { Landing } from "./components/Landing";
import { Setup } from "./components/Setup";
import { t, type Key } from "./i18n";
import { RemoteApp } from "./remote/RemoteApp";
import { roomApi } from "./room";

/** Why someone is back on the start screen. */
const ENDED: Record<string, Key> = {
  ended: "ended.ended",
  "ended-by-admin": "ended.byAdmin",
  expired: "ended.expired",
  removed: "ended.removed",
  "host-moved": "ended.hostMoved",
  unauthorized: "ended.unauthorized",
};

/** The code of a scanned join link (/join#123456), if any. */
function codeInUrl(): string {
  return location.pathname.replace(/\/+$/, "") === "/join" ? location.hash.replace(/\D/g, "").slice(0, 6) : "";
}

/**
 * Start of the app: the admin password on the very first visit, then the start screen (create or
 * join a room), then the room: the stage for the host, the remote for everyone else.
 */
export function Root() {
  const [status, setStatus] = useState<StatusInfo | null>(null);
  const [failed, setFailed] = useState(false);
  const [room, setRoom] = useState<RoomSession | null>(session.room);
  const [notice, setNotice] = useState("");
  const [pendingCode, setPendingCode] = useState(codeInUrl);

  const load = useCallback(() => {
    setFailed(false);
    api.status().then(setStatus, () => setFailed(true));
  }, []);
  useEffect(load, [load]);

  // The address stays "/" inside a room; a join code must not linger in the address bar.
  useEffect(() => {
    if (room && location.pathname !== "/" && !pendingCode) history.replaceState(null, "", "/");
  }, [room, pendingCode]);

  const enter = useCallback((s: RoomSession) => {
    setNotice("");
    setPendingCode("");
    history.replaceState(null, "", "/");
    setRoom(s);
  }, []);

  const leave = useCallback((reason = "") => {
    session.setRoom(null);
    setRoom(null);
    setNotice(reason ? t(ENDED[reason] ?? "ended.ended") : "");
  }, []);

  if (status && !status.configured) {
    return <Setup onDone={(token) => { session.setAdmin(token); load(); }} />;
  }

  // Someone in a room scanned the code of another room.
  if (room && pendingCode) {
    return (
      <SwitchRoom
        room={room}
        onStay={() => {
          setPendingCode("");
          history.replaceState(null, "", "/");
        }}
        onSwitch={async () => {
          await (room.role === "host" ? roomApi.end() : roomApi.leave()).catch(() => {});
          session.setRoom(null);
          setRoom(null);
        }}
      />
    );
  }

  if (room) {
    return room.role === "host" ? (
      <App session={room} onLeave={leave} />
    ) : (
      <RemoteApp session={room} onLeave={leave} />
    );
  }

  if (!status) {
    return (
      <div className="boot">
        <div className="hero-word small">encore</div>
        {failed && (
          <div className="boot-msg">
            <p className="muted">{t("boot.unreachable")}</p>
            <button className="btn primary" onClick={load}><Icon name="refresh" size={16} /> {t("common.retry")}</button>
          </div>
        )}
      </div>
    );
  }

  return <Landing status={status} notice={notice} initialCode={pendingCode} onEntered={enter} />;
}

function SwitchRoom({ room, onStay, onSwitch }: { room: RoomSession; onStay: () => void; onSwitch: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="guest join-screen">
      <div className="join-card">
        <img src="/favicon.svg" alt="" width={56} height={56} />
        <h2>{t("switch.title")}</h2>
        <p className="muted">{room.role === "host" ? t("switch.textHost") : t("switch.text")}</p>
        <button className="btn primary big" onClick={onStay}>{t("switch.stay")}</button>
        <button
          className="btn big"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await onSwitch();
          }}
        >
          {room.role === "host" ? t("switch.endAndJoin") : t("switch.leaveAndJoin")}
        </button>
      </div>
    </div>
  );
}
