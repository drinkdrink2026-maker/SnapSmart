import { WinInfo } from "../lib/tauri";
import { IcWindow, IcClose, IcLoader } from "./Icons";
import { useT } from "../lib/i18n";

export default function WindowPicker({
  windows,
  loading,
  onPick,
  onClose,
}: {
  windows: WinInfo[];
  loading: boolean;
  onPick: (index: number) => void;
  onClose: () => void;
}) {
  const t = useT();
  return (
    <div className="modal-mask" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <span>{t("picker.title")}</span>
          <button className="icon-btn modal-close" onClick={onClose} title={t("common.close")}>
            <IcClose size={15} />
          </button>
        </div>
        <div className="modal-body">
          {loading && (
            <div className="center-load">
              <IcLoader size={15} /> <span>{t("picker.loading")}</span>
            </div>
          )}
          {!loading && windows.length === 0 && (
            <div className="center-load">{t("picker.empty")}</div>
          )}
          {windows.map((w) => (
            <button key={w.index} className="win-row" onClick={() => onPick(w.index)}>
              <IcWindow size={16} className="win-glyph" />
              <div className="win-text">
                <div className="t">{w.title}</div>
                <div className="s">
                  {w.width} × {w.height}
                </div>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
