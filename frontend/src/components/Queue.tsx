import { api, fmtTime, statusLabel, type QueueEntry } from "../api";
import { errorText, t, tn } from "../i18n";
import { Icon } from "./Icon";

interface Props {
  queue: QueueEntry[];
  online: boolean;
  onChanged: () => void;
  onStart: () => void;
  onSearch: () => void;
}

export function Queue({ queue, online, onChanged, onStart, onSearch }: Props) {
  const move = async (i: number, d: number) => {
    const ids = queue.map((q) => q.id);
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    await api.reorder(ids).catch((e) => alert(errorText(e)));
    onChanged();
  };

  const total = queue.reduce((n, q) => n + (q.duration || 0), 0);

  if (!online) {
    return (
      <div className="page center">
        <div className="empty">
          <Icon name="cloudOff" size={40} />
          <h2>{t("queue.offlineTitle")}</h2>
          <p className="muted">{t("queue.offlineText")}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="toolbar">
        <div>
          <h2>{t("queue.title")}</h2>
          <div className="muted small">
            {queue.length ? tn("queue.summary", queue.length, { min: Math.round(total / 60) }) : t("queue.empty")}
          </div>
        </div>
        <div className="row">
          <button className="btn" onClick={onSearch}><Icon name="plus" size={16} /> {t("queue.addSong")}</button>
          {queue.length > 0 && (
            <>
              <button className="btn primary" onClick={onStart}><Icon name="play" size={16} /> {t("queue.start")}</button>
              <button className="btn ghost" onClick={async () => { if (confirm(t("queue.clearConfirm"))) { await api.clearQueue(); onChanged(); } }}>
                <Icon name="trash" size={16} />
              </button>
            </>
          )}
        </div>
      </div>
      <div className="queue">
        {queue.map((q, i) => (
          <div className="qrow" key={q.id}>
            <div className="qnum">{i + 1}</div>
            <img src={q.cover} alt="" />
            <div className="grow">
              <div className="qsinger">{q.singer || t("queue.anyone")}</div>
              <div className="muted small">
                {q.title} · {q.artist} {q.duration ? `· ${fmtTime(q.duration)}` : ""}
                {q.guest && q.guest !== q.singer ? ` · ${t("queue.addedBy", { name: q.guest })}` : ""}
              </div>
              {q.status !== "ready" && <div className={`pill ${q.status}`}>{statusLabel(q)}</div>}
            </div>
            {q.status === "error" && (
              <button
                className="icon-btn small"
                onClick={async () => { await api.retry(q.song_id).catch((e) => alert(errorText(e))); onChanged(); }}
                aria-label={t("library.retry")}
                title={t("library.retry")}
              >
                <Icon name="refresh" size={16} />
              </button>
            )}
            <button className="icon-btn small" onClick={() => move(i, -1)} disabled={i === 0} aria-label={t("queue.up")}><Icon name="up" size={16} /></button>
            <button className="icon-btn small" onClick={() => move(i, 1)} disabled={i === queue.length - 1} aria-label={t("queue.down")}><Icon name="down" size={16} /></button>
            <button className="icon-btn small" onClick={async () => { await api.dequeue(q.id); onChanged(); }} aria-label={t("common.remove")}><Icon name="x" size={16} /></button>
          </div>
        ))}
      </div>
    </div>
  );
}
