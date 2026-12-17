import { IcTextScan, IcWand, IcSparkles, IcTranslate, IcLasso, IcPolygon, IcImage, IcLayers } from "./Icons";
import { DictKey, useT } from "../lib/i18n";

const tools: {
  id: string;
  icon: (p: any) => JSX.Element;
  title: DictKey;
  desc: DictKey;
  action: DictKey;
}[] = [
  {
    id: "analyse",
    icon: IcImage,
    title: "tools.analyseTitle",
    desc: "tools.analyseDesc",
    action: "tools.analyseAction",
  },
  {
    id: "style",
    icon: IcLayers,
    title: "tools.styleTitle",
    desc: "tools.styleDesc",
    action: "tools.styleAction",
  },
  {
    id: "variants",
    icon: IcSparkles,
    title: "tools.variantsTitle",
    desc: "tools.variantsDesc",
    action: "tools.variantsAction",
  },
  {
    id: "ocr",
    icon: IcTextScan,
    title: "tools.ocrTitle",
    desc: "tools.ocrDesc",
    action: "tools.ocrAction",
  },
  {
    id: "bg",
    icon: IcWand,
    title: "tools.bgTitle",
    desc: "tools.bgDesc",
    action: "tools.bgAction",
  },
  {
    id: "smart",
    icon: IcSparkles,
    title: "tools.smartTitle",
    desc: "tools.smartDesc",
    action: "tools.smartAction",
  },
  {
    id: "translate",
    icon: IcTranslate,
    title: "tools.translateTitle",
    desc: "tools.translateDesc",
    action: "tools.translateAction",
  },
];

const selections: { icon: (p: any) => JSX.Element; title: DictKey; desc: DictKey }[] = [
  { icon: IcLasso, title: "tools.lassoTitle", desc: "tools.lassoDesc" },
  { icon: IcPolygon, title: "tools.polygonTitle", desc: "tools.polygonDesc" },
  { icon: IcImage, title: "tools.alphaTitle", desc: "tools.alphaDesc" },
];

export default function ToolsView({ onRun }: { onRun: (id: string) => void }) {
  const t = useT();
  return (
    <div className="view">
      <div className="view-head">
        <div className="view-head-text">
          <div className="view-title">{t("tools.title")}</div>
          <div className="view-sub">{t("tools.sub")}</div>
        </div>
      </div>

      <div className="view-scroll">
        <div className="hist-grid tools-grid">
          {tools.map((tl) => {
            const Icon = tl.icon;
            return (
              <div className="card card-tool" key={tl.id}>
                <div className="tool-glyph">
                  <Icon size={18} />
                </div>
                <h4>{t(tl.title)}</h4>
                <p className="hint tool-desc">{t(tl.desc)}</p>
                <button className="btn-ghost" onClick={() => onRun(tl.id)}>
                  {t(tl.action)}
                </button>
              </div>
            );
          })}
        </div>

        <div className="card" style={{ marginTop: 14 }}>
          <h4>{t("tools.selectionTitle")}</h4>
          <p className="hint">{t("tools.selectionHint")}</p>
          <div className="feature-grid">
            {selections.map((s) => {
              const Icon = s.icon;
              return (
                <div key={s.title} className="feature">
                  <div className="feature-glyph">
                    <Icon size={16} />
                  </div>
                  <div className="feature-text">
                    <div className="feature-title">{t(s.title)}</div>
                    <div className="feature-desc">{t(s.desc)}</div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
