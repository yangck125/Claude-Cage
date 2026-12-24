import React from "react";

export function ClaudeWorkingSpinner() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2">
      <circle cx="12" cy="12" r="9.4" opacity=".24" />
      <path d="M12 2.6A9.4 9.4 0 0 1 21.4 12" strokeLinecap="round" />
    </svg>
  );
}

export function claudeStatusLabel(status, tr) {
  if (!status) return undefined;
  return {
    working: tr("会话正在运行"),
    idle: tr("Agent 空闲"),
    done: tr("Claude Code 已完成回复"),
    blocked: tr("Claude Code 等待确认"),
  }[status];
}

export function ClaudeStatusMark({ status, hidden = false }) {
  if (!status) return null;
  return (
    <span className="claude-status" data-status={status} aria-hidden={hidden || undefined}>
      {status === "working" && <ClaudeWorkingSpinner />}
      {status === "blocked" && "!"}
    </span>
  );
}
