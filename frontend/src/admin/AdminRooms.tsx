import { useCallback, useEffect, useState } from "react";
import { adminApi, fmtTime, session, type AdminRoom, type AdminRoomDetail } from "../api";
import { Icon } from "../components/Icon";
import { MemberList } from "../components/RoomPage";
import { ago, errorText, t, tn } from "../i18n";
import { enterRoom, formatCode } from "../room";

/** All rooms: who is in them, what plays, and the admin's changes. */
export function AdminRooms({ onAuthFail }: { onAuthFail: (e: unknown) => void }) {
  const [rooms, setRooms] = useState<AdminRoom[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(() => adminApi.rooms().then(setRooms, onAuthFail), [onAuthFail]);
  useEffect(() => {
    void load();
    const id = window.setInterval(() => document.visibilityState === "visible" && load(), 5000);
    return () => window.clearInterval(id);
  }, [load]);

  if (!rooms) return <div className="page center"><span className="spinner" /></div>;

  return (
    <div className="page narrow">
      <div className="toolbar">
        <div>
          <h2>{t("admin.rooms")}</h2>
          <div className="muted small">{rooms.length ? tn("admin.roomCount", rooms.length) : t("admin.noRooms")}</div>
        </div>
        <a className="btn" href="/"><Icon name="plus" size={16} /> {t("admin.newRoom")}</a>
      </div>
      <p className="muted small">{t("admin.roomsText")}</p>
      <div className="room-list">
        {rooms.map((r) => (
          <RoomCard key={r.id} room={r} open={open === r.id} onToggle={() => setOpen(open === r.id ? null : r.id)} onChanged={load} onAuthFail={onAuthFail} />
        ))}
      </div>
    </div>
  );
}

function RoomCard({
  room: r, open, onToggle, onChanged, onAuthFail,
}: {
  room: AdminRoom;
  open: boolean;
  onToggle: () => void;
  onChanged: () => void;
  onAuthFail: (e: unknown) => void;
}) {
  const [detail, setDetail] = useState<AdminRoomDetail | null>(null);
  const [error, setError] = useState("");
  const [name, setName] = useState<string | null>(null);

  const loadDetail = useCallback(() => adminApi.room(r.id).then(setDetail, (e) => setError(errorText(e))), [r.id]);
  useEffect(() => {
    if (open) void loadDetail();
  }, [open, loadDetail, r.last_active, r.members.length, r.queue_length]);

  const run = async (fn: () => Promise<AdminRoomDetail | unknown>) => {
    setError("");
    try {
      const d = await fn();
      if (d && typeof d === "object" && "queue" in d) setDetail(d as AdminRoomDetail);
      onChanged();
    } catch (e) {
      if ((e as { status?: number }).status === 401) onAuthFail(e);
      else setError(errorText(e));
    }
  };

  const takeOver = async () => {
    if (!confirm(t("admin.takeOverConfirm"))) return;
    try {
      const j = await adminApi.takeOver(r.id);
      enterRoom(j);
      location.href = "/";
    } catch (e) {
      setError(errorText(e));
    }
  };

  const guests = r.members.filter((m) => m.role !== "host");
  const online = guests.filter((m) => m.online).length;
  const inThisRoom = session.room()?.roomId === r.id;

  return (
    <section className={`panel room-card ${open ? "open" : ""}`}>
      <button className="room-head" onClick={onToggle} aria-expanded={open}>
        <span className={`dot ${r.host_online ? "on" : ""}`} title={r.host_online ? t("admin.stageOnline") : t("admin.stageOffline")} />
        <div className="grow">
          <div className="room-name">{r.name || t("room.unnamed")} <span className="muted code-tag">{formatCode(r.code)}</span></div>
          <div className="muted small">
            {tn("room.peopleCount", guests.length)}{online ? ` (${t("admin.online", { n: online })})` : ""}
            {" · "}{tn("admin.queueCount", r.queue_length)}
            {" · "}{t("admin.active", { when: ago(r.last_active) })}
          </div>
          {r.now_playing && (
            <div className="small now-line">
              <Icon name={r.now_playing.playing ? "play" : "pause"} size={12} /> {r.now_playing.title} · {r.now_playing.artist}
              {r.now_playing.singer ? ` · ${t("stage.sungBy", { name: r.now_playing.singer })}` : ""}
            </div>
          )}
        </div>
        <Icon name={open ? "up" : "down"} size={18} />
      </button>

      {open && (
        <div className="room-body">
          {error && <div className="alert">{error}</div>}
          <div className="muted small">
            {t("admin.created", { when: ago(r.created_at) })} · {t("room.expires", { when: ago(r.expires_at) })}
            {inThisRoom && <> · <b>{t("admin.thisBrowser")}</b></>}
          </div>

          <div className="row">
            {name === null ? (
              <button className="btn" onClick={() => setName(r.name)}><Icon name="edit" size={16} /> {t("room.rename")}</button>
            ) : (
              <form className="row" onSubmit={(e) => { e.preventDefault(); void run(() => adminApi.renameRoom(r.id, name.trim())).then(() => setName(null)); }}>
                <input autoFocus value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder={t("landing.roomNamePlaceholder")} />
                <button className="btn primary" type="submit">{t("common.save")}</button>
                <button className="btn ghost" type="button" onClick={() => setName(null)}>{t("common.cancel")}</button>
              </form>
            )}
            <button className="btn" onClick={() => run(() => adminApi.newCode(r.id))} title={t("room.newCodeHint")}>
              <Icon name="refresh" size={16} /> {t("room.newCode")}
            </button>
            <button className="btn" onClick={takeOver} title={t("admin.takeOverHint")}>
              <Icon name="stage" size={16} /> {t("admin.takeOver")}
            </button>
            <button className="btn danger-btn" onClick={() => confirm(t("admin.endConfirm", { name: r.name || formatCode(r.code) })) && run(() => adminApi.endRoom(r.id))}>
              <Icon name="logout" size={16} /> {t("room.end")}
            </button>
          </div>

          <h3 className="section-title">{t("room.people")}</h3>
          {r.members.length ? (
            <MemberList
              members={r.members}
              onRole={(id, role) => void run(() => adminApi.setRole(r.id, id, role))}
              onKick={(id) => void run(() => adminApi.kick(r.id, id))}
            />
          ) : (
            <p className="muted small">{t("room.nobody")}</p>
          )}

          <div className="row between">
            <h3 className="section-title">{t("nav.queue")}</h3>
            {!!detail?.queue.length && (
              <button className="btn ghost" onClick={() => confirm(t("queue.clearConfirm")) && run(() => adminApi.clearQueue(r.id))}>
                <Icon name="trash" size={16} /> {t("queue.clear")}
              </button>
            )}
          </div>
          {!detail ? (
            <span className="spinner" />
          ) : detail.queue.length === 0 ? (
            <p className="muted small">{t("queue.empty")}</p>
          ) : (
            <div className="queue">
              {detail.queue.map((q, i) => (
                <div className="qrow" key={q.id}>
                  <div className="qnum">{i + 1}</div>
                  <img src={q.cover} alt="" />
                  <div className="grow">
                    <div className="qsinger">{q.singer || t("queue.anyone")}</div>
                    <div className="muted small ellipsis">{q.title} · {q.artist}{q.duration ? ` · ${fmtTime(q.duration)}` : ""}</div>
                  </div>
                  <button className="icon-btn small" aria-label={t("common.remove")} onClick={() => run(() => adminApi.dequeue(r.id, q.id))}>
                    <Icon name="x" size={16} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
