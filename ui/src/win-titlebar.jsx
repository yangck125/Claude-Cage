import React, { useEffect, useState } from "react";
import { native } from "./api";
import { useTranslation } from "./interface-language.mjs";

export function WindowsWindowControls() {
  const tr = useTranslation();
  const enabled = Boolean(window.cageWindowsTitlebar);
  const [maximized, setMaximized] = useState(() => Boolean(window.cageWindowMaximized));
  const [focused, setFocused] = useState(() => window.cageWindowFocused !== false);

  useEffect(() => {
    if (!enabled) return;
    const syncState = () => setMaximized(Boolean(window.cageWindowMaximized));
    const syncFocus = () => setFocused(window.cageWindowFocused !== false);
    window.addEventListener("cage-window-state", syncState);
    window.addEventListener("cage-window-focus", syncFocus);
    return () => {
      window.removeEventListener("cage-window-state", syncState);
      window.removeEventListener("cage-window-focus", syncFocus);
    };
  }, [enabled]);

  if (!enabled) return null;

  const invoke = action => () => {
    void native(action).catch(() => {});
  };

  return (
    <div
      className="win-window-controls"
      data-focused={focused ? "true" : "false"}
      role="group"
      aria-label={tr("窗口控制")}
    >
      <button
        type="button"
        className="win-ctrl-btn"
        aria-label={tr("最小化")}
        title={tr("最小化")}
        onClick={invoke("windowMinimize")}
      >
        <svg width="11" height="11" viewBox="0 0 11 11" fill="none" aria-hidden="true">
          <path d="M1.75 5.5h7.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
        </svg>
      </button>
      <button
        type="button"
        className="win-ctrl-btn"
        aria-label={maximized ? tr("还原") : tr("最大化")}
        title={maximized ? tr("还原") : tr("最大化")}
        onClick={invoke("windowToggleMaximize")}
      >
        {maximized ? (
          <svg width="11" height="11" viewBox="0 0 11 11" fill="none" aria-hidden="true">
            <rect x="1.65" y="3.15" width="6.2" height="6.2" rx="1.4" stroke="currentColor" strokeWidth="1.25" />
            <path d="M3.4 3.15V2.5c0-.66.54-1.2 1.2-1.2h3.9c.66 0 1.2.54 1.2 1.2v3.9c0 .66-.54 1.2-1.2 1.2h-.65" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
          </svg>
        ) : (
          <svg width="11" height="11" viewBox="0 0 11 11" fill="none" aria-hidden="true">
            <rect x="1.75" y="1.75" width="7.5" height="7.5" rx="1.6" stroke="currentColor" strokeWidth="1.25" />
          </svg>
        )}
      </button>
      <button
        type="button"
        className="win-ctrl-btn win-ctrl-close"
        aria-label={tr("关闭")}
        title={tr("关闭")}
        onClick={invoke("windowClose")}
      >
        <svg width="11" height="11" viewBox="0 0 11 11" fill="none" aria-hidden="true">
          <path d="M2.4 2.4l6.2 6.2M8.6 2.4l-6.2 6.2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  );
}
