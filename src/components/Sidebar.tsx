import { IcHome, IcHistory, IcTools, IcSettings, IcSparkles } from "./Icons";
import { DictKey, useT } from "../lib/i18n";

export type View = "home" | "history" | "tools" | "settings";

const items: { id: View; label: DictKey; icon: (p: any) => JSX.Element }[] = [
  { id: "home", label: "nav.home", icon: IcHome },
  { id: "history", label: "nav.history", icon: IcHistory },
  { id: "tools", label: "nav.tools", icon: IcTools },
  { id: "settings", label: "nav.settings", icon: IcSettings },
];

export default function Sidebar({
  view,
  onChange,
}: {
  view: View;
  onChange: (v: View) => void;
}) {
  const t = useT();
  return (
    <aside className="sidebar">
      <div className="brand" data-tauri-drag-region>
        <div className="brand-mark">
          <IcSparkles size={17} />
        </div>
        <div className="brand-name">SnapSmart</div>
      </div>

      <nav className="nav">
        {items.map((it) => {
          const Icon = it.icon;
          return (
            <button
              key={it.id}
              className={"nav-item" + (view === it.id ? " active" : "")}
              onClick={() => onChange(it.id)}
            >
              <Icon size={17} />
              <span className="nav-label">{t(it.label)}</span>
            </button>
          );
        })}
      </nav>

      <div className="sidebar-foot">
        <div className="avatar">S</div>
        <div className="foot-text">
          <div className="user-name">SnapSmart</div>
          <div className="user-plan">{t("sidebar.plan")}</div>
        </div>
      </div>
    </aside>
  );
}
