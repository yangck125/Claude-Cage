import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Archive, LoaderCircle, Plus, SquareTerminal, X } from "lucide-react";
import { moveItem, tabName } from "./workspace-state.mjs";
import { useTranslation } from "./interface-language.mjs";
import { shortcut } from "./platform.mjs";
import claudeLogo from "./claude-logo.svg";
import { showClaudeIcon } from "./shell-sessions.mjs";
import { ClaudeStatusMark, claudeStatusLabel } from "./claude-status";
import { useReorderLanding } from "./reorder-motion.mjs";

function withinStrip(bounds, y) {
  return y >= bounds.top - 12 && y <= bounds.bottom + 12;
}

function stripPosition(start, x, scroll) {
  const { slots, direction } = start;
  const delta = (x - start.startX + scroll - start.scroll) * direction;
  const position = Math.max(slots[0], Math.min(slots.at(-1), delta));
  let index = 0;
  while (index + 1 < slots.length && position >= (slots[index] + slots[index + 1]) / 2) index++;
  return { index, offset: position * direction };
}

export function TerminalStrip({ tabs, active, saved, busy, opening = 0, sidebarButton, onSelect, onClose, onCreate, onReorder, menu }) {
  const tr = useTranslation();
  const list = useRef(null);
  const pointer = useRef(null);
  const suppressClick = useRef(false);
  const [drag, setDrag] = useState(null);
  const landTabs = useReorderLanding(drag, "X");
  const previousTab = useRef(null);
  useLayoutEffect(() => {
    if (opening) list.current.lastElementChild?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [opening]);
  useLayoutEffect(() => {
    const selected = list.current.querySelector('[aria-selected="true"]')?.parentElement;
    const previous = previousTab.current;
    previousTab.current = selected;
    if (!selected) return;
    selected.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (!previous?.isConnected || previous === selected || pointer.current ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const sheet = selected.querySelector(".strip-sheet");
    const from = previous.getBoundingClientRect();
    const to = selected.getBoundingClientRect();
    if (!to.width || !from.width) return;
    const distance = from.left - to.left + (from.width - to.width) / 2;
    const animation = sheet.animate([
      { transform: `translateX(${distance}px) scaleX(${from.width / to.width})` },
      { transform: "none" },
    ], { duration: 170, easing: "cubic-bezier(.2,.8,.2,1)" });
    return () => animation.cancel();
  }, [active, tabs.length]);

  const startDrag = (event, id) => {
    if (!event.isPrimary || event.button !== 0 || busy) return;
    suppressClick.current = false;
    const rail = list.current;
    const peers = [...rail.children].filter(node => node.dataset.id && Boolean(saved[node.dataset.id]?.pinned) === Boolean(saved[id]?.pinned));
    if (peers.length < 2) return;
    const source = peers.findIndex(node => node.dataset.id === id);
    if (source < 0) return;
    // A shorter tab lands flush with the far edge of the item it passes.
    const direction = getComputedStyle(rail).direction === "rtl" ? -1 : 1;
    const gap = parseFloat(getComputedStyle(rail).columnGap) || 0;
    const widths = peers.map(node => node.getBoundingClientRect().width + gap);
    const slots = [0];
    for (let i = 1; i < peers.length; i++) {
      slots.push(slots[i - 1] + (i <= source ? widths[i - 1] : widths[i]));
    }
    pointer.current = {
      id, pointerId: event.pointerId, peers, source, index: source, direction,
      slots: slots.map(position => position - slots[source]), step: widths[source] * direction,
      startX: event.clientX, scroll: rail.scrollLeft,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const preview = (start, time) => {
    start.frame = null;
    const rail = list.current;
    if (!rail || pointer.current !== start) return;
    const bounds = rail.getBoundingClientRect();
    const inside = withinStrip(bounds, start.y);
    // Continue scrolling under a stationary pointer, independently of the mouse event rate.
    const edge = Math.min(36, bounds.width / 3);
    const speed = Math.max(0, start.x - bounds.right + edge) - Math.max(0, bounds.left + edge - start.x);
    if (inside && speed && rail.scrollWidth > rail.clientWidth) {
      const elapsed = Math.min(32, time - (start.lastFrame ?? time - 16));
      const before = rail.scrollLeft;
      rail.scrollLeft += Math.max(-1, Math.min(1, speed / edge)) * elapsed * 0.8;
      if (rail.scrollLeft !== before) start.frame = requestAnimationFrame(next => preview(start, next));
    }
    start.lastFrame = time;
    const { peers, source, step } = start;
    const { index, offset } = inside ? stripPosition(start, start.x, rail.scrollLeft) : { index: source, offset: 0 };
    peers[source].style.transform = `translateX(${offset}px)`;
    if (index === start.index) return;
    for (let i = Math.min(index, start.index); i <= Math.max(index, start.index); i++) {
      if (i === source) continue;
      const displaced = i >= Math.min(index, source) && i <= Math.max(index, source);
      peers[i].style.transform = displaced ? `translateX(${i < source ? step : -step}px)` : "";
    }
    start.index = index;
  };

  const moveDrag = event => {
    const start = pointer.current;
    if (start?.pointerId !== event.pointerId) return;
    if (!start.moved) {
      if (Math.abs(event.clientX - start.startX) < 5) return;
      start.moved = true;
      suppressClick.current = true;
      setDrag(start.id);
    }
    start.x = event.clientX;
    start.y = event.clientY;
    if (start.frame == null) start.frame = requestAnimationFrame(time => preview(start, time));
  };

  const finishDrag = (event, commit) => {
    const start = pointer.current;
    if (!start || (event && start.pointerId !== event.pointerId)) return;
    pointer.current = null;
    if (!start.moved) return;
    cancelAnimationFrame(start.frame);
    const rail = list.current;
    const valid = commit && !busy && withinStrip(rail.getBoundingClientRect(), event.clientY);
    const index = valid ? stripPosition(start, event.clientX, rail.scrollLeft).index : start.source;
    landTabs(start.peers);
    setDrag(null);
    if (index === start.source) return;
    const to = start.peers[index].dataset.id;
    const ids = tabs.map(tab => tab.id);
    const order = moveItem(ids, start.id, to, index > start.source);
    if (order !== ids) onReorder(start.id, to, order);
  };

  useEffect(() => () => cancelAnimationFrame(pointer.current?.frame), []);
  useEffect(() => {
    if (!drag) return;
    const cancel = event => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      finishDrag(null, false);
    };
    document.addEventListener("keydown", cancel, true);
    return () => document.removeEventListener("keydown", cancel, true);
  }, [drag]);

  const navigate = event => {
    if (event.target.getAttribute("role") !== "tab") return;
    const buttons = [...list.current.querySelectorAll('[role="tab"]')];
    const from = buttons.indexOf(event.target);
    const next = { Home: 0, End: buttons.length - 1, ArrowLeft: from - 1, ArrowRight: from + 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const index = (next + buttons.length) % buttons.length;
    buttons[index].focus();
    onSelect(tabs[index].id, false);
  };

  return <div className="terminal-strip">
    {sidebarButton}
    <div ref={list} role="tablist" aria-label={tr("终端")} onKeyDown={navigate} className={drag ? "is-dragging" : undefined}>
      {tabs.map(tab => {
        const selected = active === tab.id;
        const name = tabName(tab, saved, undefined, tr);
        const archive = tab.cli_session_id && !tab.closed;
        const status = !tab.closed && !tab.sessionPaused && tab.claudeStatus !== "idle" ? tab.claudeStatus : undefined;
        const statusLabel = claudeStatusLabel(status, tr);
        return <div key={tab.id} className="strip-item" data-ended={tab.closed || undefined}
          data-id={tab.id} data-dragging={drag === tab.id || undefined}>
          {selected && <div className="strip-sheet" aria-hidden="true" />}
          <button role="tab" aria-selected={selected} tabIndex={selected ? 0 : -1}
            aria-description={statusLabel}
            onPointerDown={event => startDrag(event, tab.id)} onPointerMove={moveDrag}
            onPointerUp={event => finishDrag(event, true)} onPointerCancel={event => finishDrag(event, false)}
            onLostPointerCapture={event => finishDrag(event, false)}
            data-tab-hint={name} onClick={event => {
              if (!event.detail || !suppressClick.current) onSelect(tab.id);
              suppressClick.current = false;
            }}>
            {showClaudeIcon(tab)
              ? <img width="14" height="14" src={claudeLogo} alt="Claude Code" draggable={false} />
              : <SquareTerminal size={14} />}
            <span>{name}</span>
            <ClaudeStatusMark status={status} hidden />
          </button>
          <button className="icon-button strip-close" disabled={busy} tabIndex={selected ? 0 : -1}
            aria-label="Close tab" onClick={event => onClose(tab, event.currentTarget)}>
            {archive ? <Archive size={12} /> : <X size={12} />}
          </button>
        </div>;
      })}
      {Array.from({ length: opening }, (_, index) => (
        <div key={index} className="strip-item strip-opening" aria-busy="true">
          <LoaderCircle size={14} aria-hidden="true" />
          <span>Terminal</span>
        </div>
      ))}
    </div>
    <button className="icon-button" aria-label={tr("新建终端")} title={tr("新建终端") + " " + shortcut("⌘⇧↵")}
      data-terminal-location="strip" aria-haspopup="menu" disabled={busy} onClick={onCreate}><Plus size={16} /></button>
    {menu}
  </div>;
}
