import { HistoryItem } from "../lib/tauri";
import { formatBytes, timeAgo } from "../lib/image";
import { IcCopy, IcEdit, IcTrash, IcImage, IcRefresh } from "./Icons";
import { useLang, useT } from "../lib/i18n";

export default function HistoryView({
  items,
  onEdit,
  onCopy,
  onDelete,
  onClear,
  onRefresh,
}: {
  items: HistoryItem[];
  onEdit: (id: string) => void;
  onCopy: (id: string) => void;
  onDelete: (id: string) => void;
  onClear: () => void;
  onRefresh: () => void;
}) {
  const t = useT();
  const lang = useLang();
  return (
    <div className="view">
      <div className="view-head">
        <div className="view-head-text">
          <div className="view-title">{t("history.title")}</div>
          <div className="view-sub">{t("history.sub", { n: items.length })}</div>
        </div>
        <div className="view-head-actions">
          <button className="btn-ghost" onClick={onRefresh}>
            <IcRefresh size={14} /> <span>{t("common.refresh")}</span>
          </button>
          <button
            className="btn-ghost btn-danger"
            onClick={onClear}
            disabled={!items.length}
          >
            <IcTrash size={14} /> <span>{t("common.clear")}</span>
          </button>
        </div>
      </div>

      <div className="view-scroll">
        {items.length === 0 ? (
          <div className="stage-empty" style={{ paddingTop: 80 }}>
            <div className="empty-icon">
              <IcImage size={26} />
            </div>
            <h3>{t("history.empty")}</h3>
            <p>{t("history.emptyHint")}</p>
          </div>
        ) : (
          <div className="hist-grid">
            {items.map((it) => (
              <div className="hist-item" key={it.id}>
                <div className="pic" onClick={() => onEdit(it.id)} style={{ cursor: "pointer" }}>
                  <img src={it.thumb} alt="" />
                </div>
                <div className="meta">
                  <div className="meta-text">
                    <div className="t">
                      {it.width} × {it.height}
                    </div>
                    <div className="d">
                      {timeAgo(it.created_at, lang)} · {formatBytes(it.bytes)}
                    </div>
                  </div>
                  <div className="acts">
                    <button
                      className="icon-btn"
                      title={t("common.copy")}
                      onClick={() => onCopy(it.id)}
                    >
                      <IcCopy size={14} />
                    </button>
                    <button
                      className="icon-btn"
                      title={t("common.edit")}
                      onClick={() => onEdit(it.id)}
                    >
                      <IcEdit size={14} />
                    </button>
                    <button
                      className="icon-btn icon-btn--danger"
                      title={t("common.delete")}
                      onClick={() => onDelete(it.id)}
                    >
                      <IcTrash size={14} />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
