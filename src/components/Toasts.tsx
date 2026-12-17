import { useEffect, useState } from "react";
import { IcCheck, IcClose } from "./Icons";

export type ToastKind = "info" | "ok" | "err";
export interface ToastMsg {
  id: string;
  text: string;
  kind: ToastKind;
}

export function useToasts() {
  const [toasts, setToasts] = useState<ToastMsg[]>([]);

  const push = (text: string, kind: ToastKind = "info") => {
    const id = Math.random().toString(36).slice(2);
    setToasts((t) => [...t, { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3200);
  };

  return { toasts, push };
}

function Toast({ t }: { t: ToastMsg }) {
  return (
    <div className={"toast " + (t.kind === "err" ? "err" : t.kind === "ok" ? "ok" : "")}>
      {t.kind === "ok" ? <IcCheck size={15} /> : t.kind === "err" ? <IcClose size={15} /> : null}
      <span>{t.text}</span>
    </div>
  );
}

export default function Toasts({ toasts }: { toasts: ToastMsg[] }) {
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <Toast key={t.id} t={t} />
      ))}
    </div>
  );
}

export function useInterval(fn: () => void, ms: number | null) {
  useEffect(() => {
    if (ms == null) return;
    const id = setInterval(fn, ms);
    return () => clearInterval(id);
  }, [fn, ms]);
}
