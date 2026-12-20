import { menuAnchor, placeMenu } from "./anchored-menu.mjs";
import { shortcut } from "./platform.mjs";
import { useReorderLanding } from "./reorder-motion.mjs";
import { rememberDragRelease, reorderedTap } from "./reordered-tap.mjs";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  FileCode2,
  Archive,
  LoaderCircle,
  Monitor,
  MoreHorizontal,
  ChevronDown,
  Globe2,
  Settings,
  Pencil,
  Pin,
  PinOff,
  TerminalSquare,
  UsersRound,
  X,
} from "lucide-react";
import { dropAfter, moveItem, tabName } from "./workspace-state.mjs";
import { AgentIcon } from "./agent-icon";
import claudeLogo from "./claude-logo.svg";
import { showClaudeIcon } from "./shell-sessions.mjs";
import { useTranslation } from "./interface-language.mjs";

export function TabIcon({ kind, favicon, agent, accountNumber, size = 16 }) {
  const [failed, setFailed] = useState("");
  if (kind === "terminal" && agent) return <AgentIcon accountNumber={accountNumber} size={Math.max(20, size)} />;
  if (kind === "terminal") return <TerminalSquare size={Math.max(20, size)} />;
  if (kind === "editor") return <FileCode2 size={size} />;
  if (kind === "browser-settings") return <Settings size={size} />;
  if (typeof favicon === "string" && favicon.length <= 8192 &&
      /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(favicon) && failed !== favicon)
    return <img src={favicon} className="tab-favicon" alt="" width={size} height={size}
      draggable={false} onError={() => setFailed(favicon)} />;
  return <Globe2 size={size} />;
}

// Hit-test the original slots. Animated rows can move under a stationary pointer.
function sidebarSlot(list, current, x, y) {
  const box = list.getBoundingClientRect();
  if (x < box.left || x > box.right || y < box.top || y > box.bottom) return null;
  const { items, source, grabY } = current;
  const row = items[source];
  const top = Math.max(0, Math.min(box.height - row.height, y - box.top - grabY));
  const center = top + row.height / 2;
  let index = source;
  while (index > 0 && center < items[index].top) index--;
  while (index < items.length - 1 && center > items[index].bottom) index++;
  return { index, offset: top - row.top };
}

function previewSidebar(current, slot) {
  const { items, source } = current;
  const index = slot?.index ?? source;
  const row = items[source];
  row.node.style.transform = slot ? `translateY(${slot.offset}px)` : "";
  if (index === current.index) return;
  // Only update rows crossed since the previous frame.
  for (let i = Math.min(current.index, index); i <= Math.max(current.index, index); i++) {
    if (i === source) continue;
    let shift = 0;
    if (index <= i && i < source) shift = row.bottom - items[source - 1].bottom;
    if (index >= i && i > source) shift = row.top - items[source + 1].top;
    items[i].node.style.transform = shift ? `translateY(${shift}px)` : "";
  }
  current.index = index;
}

function TerminalAction({ label, icon: Icon, disabled, onClick }) {
  return (
    <button role="menuitem" disabled={disabled} onClick={onClick}>
      <Icon size={15} />{label}
    </button>
  );
}

// Active content carries the strongest emphasis; titles and actions use the
// existing paper/selected/muted tokens, 14px type and 8px spacing in both layouts.
export function WorkspaceTabs({
  tabs,
  saved,
  active,
  label,
  horizontal = false,
  vertical = false,
  busy,
  ready,
  onSelect,
  selectOnPress = false,
  onClose,
  onRename,
  onPin,
  onReorder,
  onSidebarReorder,
  splitDrag,
  openingSession,
  sessionOpenError,
  onSessionAccount,
}) {
  const tr = useTranslation();
  const [menu, setMenu] = useState(null);
  const [drag, setDrag] = useState(null);
  const [allOpen, setAllOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [width, setWidth] = useState(0);
  const pointer = useRef(null);
  const suppressClick = useRef(false);
  const trigger = useRef();
  const list = useRef();
  useEffect(() => {
    if (!horizontal || !list.current) return;
    const observer = new ResizeObserver(([entry]) =>
      setWidth(entry.contentRect.width),
    );
    observer.observe(list.current);
    return () => observer.disconnect();
  }, [horizontal]);
  const gap = tabs.length > 20 ? 1 : 4;
  const available = Math.max(0, width - gap * Math.max(0, tabs.length - 1));
  const regularWidth = Math.min(220, available / Math.max(1, tabs.length));
  const activeWidth =
    tabs.length > 1 && tabs.some((tab) => tab.id === active)
      ? Math.min(220, Math.max(regularWidth, Math.min(160, available * 0.4)))
      : regularWidth;
  const otherWidth = Math.max(
    0,
    (available - activeWidth) / Math.max(1, tabs.length - 1),
  );
  const tabWidth = (id) =>
    id === active ? activeWidth : Math.min(220, otherWidth);
  const matchingTabs = tabs.filter((tab) =>
    `${tabName(tab, saved, undefined, tr)} ${tab.url || ""}`
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  const firstFocusable = tabs.findIndex(tab => tab.historySession
    ? !busy && openingSession !== tab.cli_session_id && !tab.sessionRunningElsewhere
    : ready || tab.kind === "terminal");
  const landRows = useReorderLanding(drag, "Y");
  const finishDrag = (commit, event) => {
    const current = pointer.current;
    if (event && current?.pointerId !== event.pointerId) return;
    pointer.current = null;
    setDrag(null);
    splitDrag.clear();
    if (!current?.moved) return;
    suppressClick.current = true;
    if (onSidebarReorder) {
      cancelAnimationFrame(current.frame);
      landRows(current.items.map(item => item.node));
    }
    if (!commit) return;
    const { clientX, clientY } = event;
    if (!tabs.find(tab => tab.id === current.id)?.historySession && splitDrag.drop(current.id, clientX, clientY)) return;
    if (onSidebarReorder) {
      const slot = sidebarSlot(list.current, current, clientX, clientY);
      if (slot && slot.index !== current.source) {
        onSidebarReorder(current.id, current.items[slot.index].id, slot.index > current.source);
      }
      return;
    }
    if (!onReorder) return;
    const over = document.elementFromPoint(clientX, clientY);
    if (!list.current?.contains(over)) return;
    if (horizontal) onReorder(current.id, null, current.order);
    else {
      const targetRow = over?.closest("[data-tab-id]");
      const target = targetRow?.dataset.tabId;
      if (target && target !== current.id &&
          Boolean(saved[target]?.pinned) === Boolean(saved[current.id]?.pinned)) {
        const after = dropAfter(targetRow, clientY);
        const ids = tabs.map(tab => tab.id);
        const order = moveItem(ids, current.id, target, after);
        if (order !== ids) onReorder(current.id, target, order);
      }
    }
  };
  useEffect(() => {
    if (!drag) return;
    const cancel = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      finishDrag(false);
    };
    document.addEventListener("keydown", cancel, true);
    return () => document.removeEventListener("keydown", cancel, true);
  }, [Boolean(drag)]);
  useEffect(() => () => {
    cancelAnimationFrame(pointer.current?.frame);
    splitDrag.clear();
  }, []);
  const startDrag = (event, tab) => {
    suppressClick.current = false;
    if (busy || (!ready && tab.kind !== "terminal") || event.button !== 0 ||
        !event.isPrimary || event.target.closest(".tab-close, .sidebar-more, .session-owner, [role=menu]")) return;
    const button = event.target.closest("button");
    if (reorderedTap(event, button)) return;
    const items = [...list.current.querySelectorAll(":scope > [data-tab-id]")].map(node => {
      const id = node.dataset.tabId;
      if (!onSidebarReorder) return { id, left: node.offsetLeft, width: node.getBoundingClientRect().width };
      const top = node.offsetTop, height = node.offsetHeight;
      return { id, node, top, height, bottom: top + height };
    });
    const group = horizontal || vertical ? items.filter(item =>
      Boolean(saved[item.id]?.pinned) === Boolean(saved[tab.id]?.pinned)) : items;
    pointer.current = {
      id: tab.id, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
      items, group, order: items.map(item => item.id), moved: false,
    };
    if (onSidebarReorder) {
      const source = items.findIndex(item => item.id === tab.id);
      const grabY = event.clientY - list.current.getBoundingClientRect().top - items[source].top;
      Object.assign(pointer.current, { source, index: source, grabY });
    }
    (button || event.currentTarget).setPointerCapture(event.pointerId);
    // Start the remote switch while the mouse is down. Keep touch scrolling,
    // keyboard activation and context menus on their usual paths.
    if (selectOnPress && button?.matches('[role="tab"]') && event.pointerType === "mouse" && !event.ctrlKey) {
      suppressClick.current = true;
      onSelect(tab.id);
    }
  };
  const moveDrag = (event) => {
    const current = pointer.current;
    // Captured WebKit drags may report buttons=0 before pointerup.
    if (current?.pointerId !== event.pointerId) return;
    let dx = event.clientX - current.startX;
    if (!current.moved && Math.hypot(dx, event.clientY - current.startY) < 5) return;
    if (onSidebarReorder) {
      if (!current.moved) setDrag({ id: current.id });
      current.moved = true;
      current.x = event.clientX;
      current.y = event.clientY;
      if (current.frame == null) current.frame = requestAnimationFrame(() => {
        current.frame = null;
        if (!list.current || pointer.current !== current) return;
        const slot = sidebarSlot(list.current, current, current.x, current.y);
        if (!slot && !tabs.find(tab => tab.id === current.id)?.historySession) {
          current.splitSide = splitDrag.hover(current.id, current.x, current.y);
        } else if (current.splitSide) {
          splitDrag.clear();
          current.splitSide = null;
        }
        previewSidebar(current, slot);
      });
      return;
    }
    current.moved = true;
    const dropSide = tabs.find(tab => tab.id === current.id)?.historySession ? null : splitDrag.hover(current.id, event.clientX, event.clientY);
    if (!horizontal || dropSide) {
      setDrag({ id: current.id, offsets: {}, widths: {} });
      return;
    }
    const item = current.items.find(item => item.id === current.id);
    // Clamp the tab's drawing to its group, but let the pointer cross the last tab's center.
    const center = item.left + item.width / 2 + dx;
    dx = Math.max(
      current.group[0].left - item.left,
      Math.min(
        dx,
        current.group.at(-1).left +
          current.group.at(-1).width -
          item.left -
          item.width,
      ),
    );
    const rest = current.group.filter((other) => other.id !== item.id);
    const target = rest.filter(
      (other) => center > other.left + other.width / 2,
    ).length;
    const groupOrder = rest.map((other) => other.id);
    groupOrder.splice(target, 0, item.id);
    let at = 0;
    current.order = current.items.map((other) =>
      current.group.includes(other) ? groupOrder[at++] : other.id,
    );
    let left = current.items[0].left;
    const offsets = {};
    for (const id of current.order) {
      const original = current.items.find((other) => other.id === id);
      offsets[id] = id === item.id ? dx : left - original.left;
      left += original.width + gap;
    }
    setDrag({
      id: item.id,
      offsets,
      widths: Object.fromEntries(
        current.items.map((item) => [item.id, item.width]),
      ),
    });
  };
  const showMenu = (tab, event) => {
    event.preventDefault();
    trigger.current = event.currentTarget;
    setMenu({ tab, ...menuAnchor(event) });
  };
  const actionMenu = useRef(null);
  useLayoutEffect(() => {
    if (menu && actionMenu.current) placeMenu(actionMenu.current, menu);
  }, [menu]);
  useEffect(() => {
    if (horizontal) return;
    list.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, horizontal, tabs.length]);
  useEffect(() => {
    if (!menu && !allOpen) return;
    const dismiss = (event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setMenu(null);
        setAllOpen(false);
        trigger.current?.focus();
      }
    };
    const outside = (event) => {
      if (event.target.closest(".all-tabs-menu") || trigger.current?.contains(event.target)) return;
      setAllOpen(false);
    };
    document.addEventListener("keydown", dismiss);
    document.addEventListener("click", outside, true);
    return () => {
      document.removeEventListener("keydown", dismiss);
      document.removeEventListener("click", outside, true);
    };
  }, [menu, allOpen]);
  const menuTab = menu && tabs.find(tab => tab.id === menu.tab.id);
  const sidebar = !horizontal && !vertical;
  useEffect(() => {
    if (sidebar && menu) document.querySelector(".sidebar-action-menu button:enabled")?.focus();
  }, [menu, sidebar]);
  const actions = menuTab && sidebar ? (
    <div ref={actionMenu} className="menu workspace-tab-menu sidebar-action-menu"
      role="menu" aria-label={tr("{0} 的操作", tabName(menuTab, saved, undefined, tr))}
      onClick={() => setMenu(null)}>
        {menuTab.historySession && !menuTab.sessionRunningElsewhere && onSessionAccount && menuTab.historySession.account_id && (
          <TerminalAction label={tr("用其他账号继续")} icon={UsersRound} disabled={busy || openingSession === menuTab.cli_session_id} onClick={() => onSessionAccount(menuTab.historySession)} />
        )}
        <TerminalAction label={saved[menuTab.id]?.pinned ? tr("取消置顶") : tr("置顶")}
          icon={saved[menuTab.id]?.pinned ? PinOff : Pin} disabled={busy} onClick={() => onPin(menuTab.id)} />
        <TerminalAction label={tr("重命名")} icon={Pencil} disabled={busy} onClick={() => onRename(menuTab)} />
        <TerminalAction label={menuTab.cli_session_id && !menuTab.closed ? tr("归档") : tr("关闭终端")} icon={menuTab.cli_session_id && !menuTab.closed ? Archive : X} disabled={busy} onClick={() => onClose(menuTab, trigger.current)} />
    </div>
  ) : menu && (
    <div className="menu workspace-tab-menu"
      ref={actionMenu}
      role="menu" aria-label={tr("标签操作")}>
              <button
                role="menuitem"
                onClick={() => {
                  setMenu(null);
                  onRename(menu.tab);
                }}
              >
                {tr("重命名标签")}
              </button>
              <button
                role="menuitem"
                onClick={() => {
                  setMenu(null);
                  onPin(menu.tab.id);
                }}
              >
                <Pin size={14} />
                {saved[menu.tab.id]?.pinned ? tr("取消置顶") : tr("置顶标签")}
              </button>
              <button
                role="menuitem"
                onClick={() => {
                  setMenu(null);
                  onClose(menu.tab);
                }}
              >
                <X size={15} />
                {tr("关闭标签")}<kbd>{shortcut("⌘W")}</kbd>
              </button>
    </div>
  );
  return (
    <>
      <div
        ref={list}
        role="tablist"
        aria-label={label}
        aria-orientation={horizontal ? "horizontal" : "vertical"}
        className={
          horizontal || vertical
            ? `browser-tabs ${vertical ? "browser-tabs-vertical" : ""} ${drag ? "is-dragging" : ""}`
            : drag && onSidebarReorder ? "sidebar-tabs is-dragging" : "sidebar-tabs"
        }
        style={
          horizontal
            ? {
                gap,
                width: tabs.length * 220 + gap * Math.max(0, tabs.length - 1),
                flex: "0 1 auto",
              }
            : undefined
        }
      >
        {tabs.map((tab, index) => {
          const title = tabName(tab, saved, undefined, tr);
          const opening = Boolean(openingSession) && openingSession === tab.cli_session_id;
          const runningElsewhere = tab.sessionRunningElsewhere;
          const runningNotice = tr(tab.sessionClaudeDesktop
            ? "Claude Desktop 占用中，请先在 Claude Desktop 中退出此会话再接续"
            : "其他窗口占用中，退出原会话后可接续");
          const activity = !horizontal && !vertical && !opening && !runningElsewhere && !tab.sessionPaused && tab.claudeStatus;
          const activityLabel = activity && {
            working: tr("会话正在运行"), idle: tr("Agent 空闲"),
            done: tr("Claude Code 已完成回复"), blocked: tr("Claude Code 等待确认"),
          }[activity];
          const OwnerIcon = tab.sessionClaudeDesktop ? Monitor : TerminalSquare;
          const openError = tab.historySession && sessionOpenError?.id === tab.cli_session_id ? sessionOpenError.message : "";
          const errorID = `session-open-error-${tab.cli_session_id}`;
          return (
            <React.Fragment key={tab.id}>
            <div
              data-tab-id={tab.id}
              className={`${horizontal || vertical ? "browser-tab" : "sidebar-tab"} ${runningElsewhere ? "session-occupied" : ""} ${tab.id === active ? "active" : ""} ${tab.closed ? "ended" : ""} ${drag?.id === tab.id ? "dragging" : ""} ${horizontal && tabWidth(tab.id) < 96 ? "compact" : ""} ${horizontal && tabWidth(tab.id) < 40 ? "tiny" : ""} ${horizontal && tabWidth(tab.id) < 24 ? "sliver" : ""}`}
              style={
                horizontal
                  ? {
                      width: drag?.widths[tab.id] ?? tabWidth(tab.id),
                      transform: drag
                        ? `translateX(${drag.offsets[tab.id] || 0}px)`
                        : undefined,
                    }
                  : undefined
              }
              onPointerDown={(event) => startDrag(event, tab)}
              onPointerUpCapture={rememberDragRelease}
              onPointerMove={moveDrag}
              onPointerUp={(event) => finishDrag(true, event)}
              onPointerCancel={event => finishDrag(false, event)}
              onLostPointerCapture={event => finishDrag(false, event)}
              onClickCapture={(event) => {
                if (event.detail && suppressClick.current) {
                  event.preventDefault();
                  event.stopPropagation();
                  suppressClick.current = false;
                }
              }}
            >
              <button
                role={tab.historySession ? undefined : "tab"}
                className={tab.historySession ? "sidebar-session" : undefined}
                aria-busy={opening || undefined}
                aria-describedby={openError ? errorID : undefined}
                aria-description={tab.sessionPaused ? tr("已暂停") : runningElsewhere ? runningNotice : activityLabel || undefined}
                aria-label={[title, tab.claudeLabel].filter(Boolean).join(" · ")}
                aria-selected={tab.historySession ? undefined : tab.id === active}
                aria-keyshortcuts={[
                  !horizontal && !vertical && "F2",
                  onSidebarReorder && tabs.length > 1 && "Alt+ArrowUp Alt+ArrowDown",
                ].filter(Boolean).join(" ") || undefined}
                tabIndex={
                  tab.id === active ||
                  (!tabs.some((t) => t.id === active) && index === firstFocusable)
                    ? 0
                    : -1
                }
                disabled={tab.historySession ? busy || opening || runningElsewhere : !ready && tab.kind !== "terminal"}
                data-tab-hint={tab.kind === "terminal" && !runningElsewhere ? title : undefined}
                title={runningElsewhere ? `${title}\n${runningNotice}` : tab.kind === "terminal" ? undefined : tab.url ? `${title}\n${tab.url}` : title}
                onClick={() => onSelect(tab.id)}
                onContextMenu={(event) => showMenu(tab, event)}
                onKeyDown={(event) => {
                  if (onSidebarReorder && event.altKey && ["ArrowUp", "ArrowDown"].includes(event.key)) {
                    event.preventDefault();
                    const after = event.key === "ArrowDown";
                    const target = tabs[index + (after ? 1 : -1)];
                    if (target) {
                      onSidebarReorder(tab.id, target.id, after);
                      const button = event.currentTarget;
                      requestAnimationFrame(() => button.focus());
                    }
                    return;
                  }
                  // F2 renames the focused sidebar row through the same handler
                  // as its menu. Only this row button listens, so terminals,
                  // browser pages, editors and form fields keep their own F2.
                  if (event.key === "F2" && !horizontal && !vertical && !event.repeat &&
                      !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
                    event.preventDefault();
                    if (!busy) onRename(tab);
                    return;
                  }
                  if (event.key === "F10" && event.shiftKey) {
                    showMenu(tab, event);
                    return;
                  }
                  const prev = horizontal ? "ArrowLeft" : "ArrowUp";
                  const next = horizontal ? "ArrowRight" : "ArrowDown";
                  if (![prev, next, "Home", "End"].includes(event.key)) return;
                  event.preventDefault();
                  const buttons = [...list.current.querySelectorAll('[role="tab"], .sidebar-session')];
                  const enabled = buttons.map((button, at) => ({button, at})).filter(item => !item.button.disabled);
                  const from = enabled.findIndex(item => item.at === index);
                  const target = enabled[
                    event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? enabled.length - 1
                        : (from +
                            (event.key === prev ? -1 : 1) +
                            enabled.length) %
                          enabled.length];
                  target?.button.focus();
                  if (target && !tabs[target.at].historySession) onSelect(tabs[target.at].id, false);
                }}
              >
                {showClaudeIcon(tab) ? <img src={claudeLogo} width="15" height="15" alt="Claude Code" draggable={false} /> : <TabIcon kind={tab.kind} favicon={tab.favicon} size={15}
                  agent={tab.terminalKind === "claude-login"}
                  accountNumber={tab.claudeAccountNumber} />}
                <span>{title}</span>
                {tab.claudeLabel && <small className="claude-tab-profile">{tab.claudeLabel}</small>}
                {tab.sessionWorktree && <small className="session-worktree-label">{tr("工作树 {0}", tab.sessionWorktree)}</small>}
                {saved[tab.id]?.pinned && <Pin size={11} className="tab-pin" />}
                {tab.sessionPaused && <small className="session-paused-label">{tr("已暂停")}</small>}
                {!horizontal && !vertical && tab.kind === "terminal" && !tab.historySession && (tab.closed
                  ? <small className="terminal-state-label">{tr("已结束")}</small>
                  : tab.host_input && <small className="terminal-state-label">{tr("本机控制")}</small>)}
                {activity && <span className="session-activity claude-status" data-status={activity} aria-hidden="true">
                  {activity === "working" && <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2">
                    <circle cx="12" cy="12" r="9.4" opacity=".24" />
                    <path d="M12 2.6A9.4 9.4 0 0 1 21.4 12" strokeLinecap="round" />
                  </svg>}
                  {activity === "blocked" && "!"}
                </span>}
                {!activity && !tab.sessionPaused && !horizontal && !vertical && (opening || tab.sessionActive && !runningElsewhere) &&
                  <LoaderCircle size={13} className="spin session-activity" role="img" aria-label={opening ? tr("正在打开会话") : tr("会话正在运行")} />}
              </button>
              {!horizontal && !vertical && runningElsewhere &&
                <span className="session-owner" role="img" aria-label={runningNotice} tabIndex={0}>
                  <OwnerIcon size={15} aria-hidden="true" />
                </span>}
              {horizontal || vertical ? (
                <button
                  className="tab-close icon-button"
                  aria-label={tr("关闭 {0}", (title))}
                  disabled={busy}
                  onClick={() => onClose(tab)}
                >
                  <X size={14} />
                </button>
              ) : (
                <button className="icon-button sidebar-more" aria-label={tr("{0} 的操作", title)}
                  aria-haspopup="menu" aria-expanded={menuTab?.id === tab.id}
                  onClick={event => showMenu(tab, event)}><MoreHorizontal size={15} /></button>
              )}
            </div>
            {openError && <p id={errorID} className="sidebar-session-open-error" role="alert">{openError}</p>}
            </React.Fragment>
          );
        })}
      </div>
      {horizontal && (
        <div className="browser-all-tabs">
          <button
            className="icon-button"
            aria-label={tr("搜索标签页")}
            title={tr("搜索标签页")}
            aria-expanded={allOpen}
            onClick={(event) => {
              trigger.current = event.currentTarget;
              setAllOpen(!allOpen);
              setQuery("");
            }}
          >
            <ChevronDown size={16} />
          </button>
          {allOpen && (
            <>

              <div
                className="menu all-tabs-menu"
                role="dialog"
                aria-label={tr("搜索标签页")}
              >
                <input
                  autoFocus
                  aria-label={tr("搜索已打开的标签页")}
                  placeholder={tr("搜索标签页")}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
                <div className="all-tabs-results">
                  {matchingTabs.length === 0 && (
                    <p className="favorites-empty">{tr("没有匹配的标签页")}</p>
                  )}
                  {matchingTabs.map((tab) => (
                    <button
                      key={tab.id}
                      title={tab.url}
                      onClick={() => {
                        setAllOpen(false);
                        onSelect(tab.id);
                      }}
                    >
                      <TabIcon kind={tab.kind} favicon={tab.favicon}
                        agent={tab.terminalKind === "claude" || tab.terminalKind === "claude-login" || Boolean(tab.cli_session_id) || Boolean(tab.claude_account_id)}
                        accountNumber={tab.claudeAccountNumber} />
                      <span>{tabName(tab, saved, undefined, tr)}</span>
                      {tab.id === active && (
                        <span className="current-tab-marker">{tr("当前")}</span>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      )}
      {menu && (!sidebar || menuTab) &&
        createPortal(
          <>
            <div className="menu-dismiss" onClick={() => setMenu(null)} />
            {actions}
          </>,
          document.body,
        )}
    </>
  );
}
