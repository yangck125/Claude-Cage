import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Archive, Plus, SquareTerminal, X } from "lucide-react";
import { moveItem, tabName } from "./workspace-state.mjs";
import { useTranslation } from "./interface-language.mjs";
import { shortcut } from "./platform.mjs";
import claudeLogo from "./claude-logo.svg";
import { showClaudeIcon } from "./shell-sessions.mjs";

export function TerminalStrip({ tabs, active, saved, busy, onSelect, onClose, onCreate, onReorder, menu }) {
  const tr = useTranslation();
  const list = useRef(null);
  const pointer = useRef(null);
  const suppressClick = useRef(false);
  const [drag, setDrag] = useState(null);
  useLayoutEffect(() => {
    list.current.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, tabs.length]);

  const startDrag = (event, id) => {
    if (!event.isPrimary || event.button !== 0 || busy) return;
    suppressClick.current = false;
    pointer.current = { id, pointerId: event.pointerId, x: event.clientX };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const dropTarget = (event, from) => {
    const rail = list.current;
    const bounds = rail.getBoundingClientRect();
    if (event.clientY < bounds.top - 12 || event.clientY > bounds.bottom + 12) return null;
    const x = event.clientX;
    if (x < bounds.left + 20) rail.scrollLeft -= 16;
    if (x > bounds.right - 20) rail.scrollLeft += 16;
    const peers = [...rail.children].filter(item => Boolean(saved[item.dataset.id]?.pinned) === Boolean(saved[from]?.pinned));
    const source = peers.findIndex(item => item.dataset.id === from);
    if (source === -1) return null;
    let target = source;
    peers.forEach((item, index) => {
      const rect = item.getBoundingClientRect();
      const center = rect.left + rect.width / 2;
      if (index < source && x <= center) target = Math.min(target, index);
      if (index > source && x >= center) target = index;
    });
    return target === source ? null : { to: peers[target].dataset.id, after: target > source };
  };

  const moveDrag = event => {
    const start = pointer.current;
    if (start?.pointerId !== event.pointerId) return;
    if (!start.moved && Math.abs(event.clientX - start.x) < 5) return;
    start.moved = true;
    suppressClick.current = true;
    setDrag({ from: start.id, target: dropTarget(event, start.id) });
  };

  const finishDrag = (event, commit) => {
    const start = pointer.current;
    if (start?.pointerId !== event.pointerId) return;
    pointer.current = null;
    setDrag(null);
    if (!commit || !start.moved || busy) return;
    const target = dropTarget(event, start.id);
    if (target) onReorder(start.id, target.to, moveItem(tabs.map(tab => tab.id), start.id, target.to, target.after));
  };

  useEffect(() => {
    if (!drag) return;
    const cancel = event => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      pointer.current = null;
      setDrag(null);
    };
    document.addEventListener("keydown", cancel, true);
    return () => document.removeEventListener("keydown", cancel, true);
  }, [Boolean(drag)]);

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
    <div ref={list} role="tablist" aria-label={tr("终端")} onKeyDown={navigate}>
      {tabs.map(tab => {
        const selected = active === tab.id;
        const name = tabName(tab, saved, undefined, tr);
        const archive = tab.cli_session_id && !tab.closed;
        const drop = drag?.target?.to === tab.id ? (drag.target.after ? "after" : "before") : undefined;
        return <div key={tab.id} className="strip-item" data-ended={tab.closed || undefined}
          data-id={tab.id} data-dragging={drag?.from === tab.id || undefined} data-drop={drop}>
          <button role="tab" aria-selected={selected} tabIndex={selected ? 0 : -1}
            onPointerDown={event => startDrag(event, tab.id)} onPointerMove={moveDrag}
            onPointerUp={event => finishDrag(event, true)} onPointerCancel={event => finishDrag(event, false)}
            onLostPointerCapture={event => finishDrag(event, false)}
            title={name} onClick={event => {
              if (!event.detail || !suppressClick.current) onSelect(tab.id);
              suppressClick.current = false;
            }}>
            {showClaudeIcon(tab)
              ? <img width="14" height="14" src={claudeLogo} alt="Claude Code" draggable={false} />
              : <SquareTerminal size={14} />}
            <span>{name}</span>
          </button>
          <button className="icon-button strip-close" disabled={busy} tabIndex={selected ? 0 : -1}
            aria-label={archive ? tr("归档") : tr("关闭 {0}", name)} onClick={event => onClose(tab, event.currentTarget)}>
            {archive ? <Archive size={12} /> : <X size={12} />}
          </button>
        </div>;
      })}
    </div>
    <button className="icon-button" aria-label={tr("新建终端")} title={tr("新建终端") + " " + shortcut("⌘⇧↵")}
      data-terminal-location="strip" aria-haspopup="menu" disabled={busy} onClick={onCreate}><Plus size={16} /></button>
    {menu}
  </div>;
}
