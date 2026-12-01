import { useEffect, useState } from "react";
import type { Member, Role } from "../api";
import { ago, errorText, t, tn, waitText } from "../i18n";
import { formatCode, joinUrl, type HostRoom } from "../room";
import { Icon } from "./Icon";
import { QrCode } from "./QrCode";

interface Props {
  room: HostRoom;
  online: boolean;
}

/** The host's view of the room: how to join, who is in it, and the room itself. */
export function RoomPage({ room, online }: Props) {
  const { info } = room;
  const [, tick] = useState(0);
  const [renaming, setRenaming] = useState<string | null>(null);

  // keeps "joined x min ago" and the lock countdown fresh
  useEffect(() => {
    const id = window.setInterval(() => tick((n) => n + 1), 30000);
    return () => window.clearInterval(id);
  }, []);

  if (!online) {
    return (
      <div className="page center">
        <div className="empty">
          <Icon name="cloudOff" size={40} />
          <h2>{t("room.offlineTitle")}</h2>
          <p className="muted">{t("room.offlineText")}</p>
        </div>
      </div>
    );
  }

  if (!info) {
    return (
      <div className="page center">
        <span className="spinner" />
      </div>
    );
  }

  const url = joinUrl();
  const guests = info.members.filter((m) => m.role !== "host");

  return (
    <div className="page narrow">
      <div className="toolbar">
        <div className="grow">
          {renaming === null ? (
            <h2 className="room-title">
              {info.name || t("room.unnamed")}
              <button className="icon-btn small" onClick={() => setRenaming(info.name)} aria-label={t("room.rename")} title={t("room.rename")}>
                <Icon name="edit" size={16} />
              </button>
            </h2>
          ) : (
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault();
                void room.rename(renaming.trim()).then(() => setRenaming(null));
              }}
            >
              <input autoFocus value={renaming} maxLength={40} onChange={(e) => setRenaming(e.target.value)} placeholder={t("landing.roomNamePlaceholder")} />
              <button className="btn primary" type="submit"><Icon name="check" size={16} /> {t("common.save")}</button>
              <button className="btn ghost" type="button" onClick={() => setRenaming(null)}>{t("common.cancel")}</button>
            </form>
          )}
          <div className="muted small">
            <span className={`dot ${room.connected ? "on" : ""}`} /> {room.connected ? t("room.connected") : t("room.connecting")}
            {" · "}
            {t("room.expires", { when: ago(info.expires_at) })}
          </div>
        </div>
        <div className="row">
          <button className="btn" onClick={() => room.newCode()} title={t("room.newCodeHint")}>
            <Icon name="refresh" size={16} /> {t("room.newCode")}
          </button>
          <button className="btn ghost" onClick={() => confirm(t("room.endConfirm")) && room.end()}>
            <Icon name="logout" size={16} /> {t("room.end")}
          </button>
        </div>
      </div>

      {!!room.error && <div className="alert">{errorText(room.error)}</div>}
      {info.join_locked_for > 0 && <div className="alert">{t("room.joinLocked", { wait: waitText(info.join_locked_for) })}</div>}

      <div className="party-join">
        <QrCode text={`${url}#${info.code}`} size={196} />
        <div className="party-join-text">
          <div className="muted">{t("room.scanOrOpen")}</div>
          <div className="party-url">{url.replace(/^https?:\/\//, "")}</div>
          <div className="muted">{t("room.andEnter")}</div>
          <div className="party-code">{formatCode(info.code)}</div>
        </div>
      </div>

      <h3 className="section-title">
        {t("room.people")} <span className="muted">{guests.length || ""}</span>
      </h3>
      <p className="muted small roles-note">{t("room.rolesNote")}</p>
      {guests.length === 0 ? (
        <p className="muted">{t("room.nobody")}</p>
      ) : (
        <MemberList members={guests} onRole={room.setRole} onKick={room.kick} />
      )}
    </div>
  );
}

/** People in a room with their role; host and admins change roles and remove people. */
export function MemberList({
  members, me, onRole, onKick,
}: {
  members: Member[];
  me?: string;
  onRole?: (id: string, role: Role) => void;
  onKick?: (id: string) => void;
}) {
  return (
    <div className="queue">
      {members.map((m) => (
        <div className="qrow" key={m.id}>
          <span className={`dot ${m.online ? "on" : ""}`} title={m.online ? t("room.online") : t("room.offline")} />
          <div className="grow">
            <div className="qsinger">
              {m.role === "host" ? t("role.stage") : m.name} <span className={`role-tag ${m.role}`}>{roleLabel(m.role)}</span>
              {m.id === me && <span className="mine-tag">{t("room.you")}</span>}
            </div>
            <div className="muted small">{t("room.joined", { when: ago(m.joined_at) })}</div>
          </div>
          {m.role !== "host" && m.id !== me && onRole && (
            <button
              className="btn small-btn"
              onClick={() => onRole(m.id, m.role === "admin" ? "member" : "admin")}
              title={m.role === "admin" ? t("room.makeMemberHint") : t("room.makeAdminHint")}
            >
              {m.role === "admin" ? t("room.makeMember") : t("room.makeAdmin")}
            </button>
          )}
          {m.role !== "host" && m.id !== me && onKick && (
            <button
              className="icon-btn small"
              onClick={() => confirm(t("room.removeConfirm", { name: m.name })) && onKick(m.id)}
              aria-label={t("room.remove", { name: m.name })}
              title={t("room.remove", { name: m.name })}
            >
              <Icon name="x" size={16} />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

export function roleLabel(role: Role): string {
  return role === "host" ? t("role.host") : role === "admin" ? t("role.admin") : t("role.member");
}

export function peopleCount(n: number): string {
  return tn("room.peopleCount", n);
}
