/**
 * 全局提示条。只用于「点了却没发生什么」的场合（链接指向未挂载目录、编辑器没找到），
 * 几秒后自动消失，不打断阅读。带动作（如「撤销」）的多留一会儿，给人反应的时间。
 */
import { useEffect } from "react";

import { useStore } from "../store";

import "./Toast.css";

export function Toast() {
  const msg = useStore((s) => s.toast);
  const notify = useStore((s) => s.notify);
  const raw = useStore((s) => s.toastAction);
  const action = raw && raw.for === msg ? raw : null;

  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => notify(null), action ? 6000 : 3600);
    return () => clearTimeout(t);
  }, [msg, notify, action]);

  if (!msg) return null;
  return (
    <div className="toast" onClick={() => notify(null)}>
      {msg}
      {action && (
        <button
          className="toast-act"
          onClick={(e) => {
            e.stopPropagation();
            notify(null);
            action.run();
          }}
        >
          {action.label}
        </button>
      )}
    </div>
  );
}
