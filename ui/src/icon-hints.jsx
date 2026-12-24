import { useEffect } from "react";
import { tabHintPosition } from "./tab-hint-position.mjs";
import "./icon-hints.css";

const TAB_HINT_DELAY_MS = 450;

// One delegated hint covers both workbench surfaces, including controls rendered later.
export function IconHints() {
  useEffect(() => {
    const hint = document.createElement("div");
    hint.className = "icon-hint";
    hint.setAttribute("role", "tooltip");
    hint.hidden = true;
    document.body.append(hint);
    let current = null;
    let savedTitle = null;
    let temporaryLabel = false;
    let hovering = null;
    let pointer = null;
    let focused = null;
    let hoverTimer;
    let touchTimer;
    let longPressed = null;
    // A control can stay under the pointer while its label changes, including
    // when another window hides account names.
    const labelObserver = new MutationObserver(dismiss);

    function candidate(node) {
      const element = node instanceof Element ? node.closest('button, a[href], [role="button"], [role="img"][aria-label], svg[aria-label]') : null;
      if (!element || element.closest(".icon-hint") || element.hasAttribute("data-no-hint")) return null;
      if (element.hasAttribute("data-tab-hint")) return element;
      const isImage = element.matches('[role="img"], svg');
      if (isImage && element.closest('button, a[href], [role="button"]')) return null;
      if (!isImage) {
        const clone = element.cloneNode(true);
        clone.querySelectorAll('svg, img, [aria-hidden="true"], .sr-only, .visually-hidden').forEach(child => child.remove());
        if (clone.textContent.trim()) return null;
        if (!element.querySelector('svg, img, [aria-hidden="true"]')) return null;
      }
      const label = element.getAttribute("title") || element.getAttribute("aria-label") || element.querySelector("img[alt]")?.getAttribute("alt");
      return label?.trim() ? element : null;
    }

    function hide() {
      clearTimeout(hoverTimer);
      labelObserver.disconnect();
      if (current && savedTitle !== null && !current.hasAttribute("title")) current.setAttribute("title", savedTitle);
      if (current && temporaryLabel && current.getAttribute("aria-label") === savedTitle) current.removeAttribute("aria-label");
      current = null;
      savedTitle = null;
      temporaryLabel = false;
      hint.hidden = true;
      hint.textContent = "";
    }
    function show(element, point = null) {
      if (!element?.isConnected || element.matches('[aria-haspopup="menu"][aria-expanded="true"]')) { hide(); return; }
      if (current === element) return;
      hide();
      const tabTitle = element.dataset.tabHint;
      if (tabTitle && element.closest(".is-dragging")) return;
      current = element;
      savedTitle = element.getAttribute("title");
      hint.classList.toggle("tab-hint", Boolean(tabTitle));
      hint.textContent = tabTitle || savedTitle || element.getAttribute("aria-label") || element.querySelector("img[alt]")?.getAttribute("alt");
      if (savedTitle !== null) {
        if (!element.hasAttribute("aria-label")) { element.setAttribute("aria-label", savedTitle); temporaryLabel = true; }
        element.removeAttribute("title");
      }
      labelObserver.observe(element, { attributeFilter: ["title", "aria-label", "data-tab-hint"] });
      (element.closest("dialog[open]") || document.body).append(hint);
      hint.hidden = false;
      const box = element.getBoundingClientRect();
      const tip = hint.getBoundingClientRect();
      if (tabTitle) {
        const pos = tabHintPosition(point, tip, { width: window.innerWidth, height: window.innerHeight }, box);
        hint.style.left = `${pos.left}px`;
        hint.style.top = `${pos.top}px`;
        return;
      }
      const left = Math.max(8, Math.min(window.innerWidth - tip.width - 8, box.left + (box.width - tip.width) / 2));
      const top = box.bottom + 8 + tip.height <= window.innerHeight ? box.bottom + 8 : Math.max(8, box.top - tip.height - 8);
      hint.style.left = `${left}px`;
      hint.style.top = `${top}px`;
    }
    function scheduleTabHint(element, x, y) {
      clearTimeout(hoverTimer);
      pointer = { x, y };
      hoverTimer = setTimeout(() => {
        if (hovering === element) show(element, pointer);
      }, TAB_HINT_DELAY_MS);
    }
    function over(event) {
      if (event.pointerType === "touch") return;
      const element = candidate(event.target);
      if (element === hovering) return;
      hovering = element;
      pointer = null;
      if (element?.dataset.tabHint) {
        hide();
        if (!event.buttons) scheduleTabHint(element, event.clientX, event.clientY);
      } else if (element) show(element);
      else hide();
    }
    function out(event) {
      if (event.pointerType === "touch" || !hovering || hovering.contains(event.relatedTarget)) return;
      hovering = null;
      pointer = null;
      if (focused) show(focused); else hide();
    }
    // Script and pointer focus (a dialog focusing its close button) must not pop a hint.
    function keyboardFocus(element) {
      try { return element.matches(":focus-visible"); } catch { return true; }
    }
    function focus(event) {
      const element = candidate(event.target);
      focused = element && keyboardFocus(element) ? element : null;
      if (focused) show(focused);
    }
    function blur(event) { if (focused === event.target) { focused = null; if (hovering) show(hovering, pointer); else hide(); } }
    function down(event) {
      if (hovering?.dataset.tabHint || current?.dataset.tabHint) dismiss();
      if (event.pointerType !== "touch") return;
      clearTimeout(touchTimer);
      longPressed = null;
      hide();
      const element = candidate(event.target);
      if (element) touchTimer = setTimeout(() => { longPressed = element; show(element); }, 500);
    }
    function up() { clearTimeout(touchTimer); }
    function move(event) {
      if (event.pointerType === "touch") { clearTimeout(touchTimer); return; }
      if (!hovering?.dataset.tabHint) return;
      if (event.buttons) { clearTimeout(hoverTimer); return; }
      // Track the resting cursor position before the hint opens so it appears
      // right where the pointer stopped, not where it crossed the item border.
      if (current !== hovering) scheduleTabHint(hovering, event.clientX, event.clientY);
    }
    function click(event) {
      const wasLongPress = longPressed?.contains(event.target);
      if (wasLongPress) { event.preventDefault(); event.stopImmediatePropagation(); }
      longPressed = null;
      if (!wasLongPress) dismiss();
    }
    function contextMenu(event) { if (longPressed?.contains(event.target)) event.preventDefault(); }
    function key(event) { if (event.key === "Escape") dismiss(); }
    function dismiss() { clearTimeout(touchTimer); hovering = null; pointer = null; focused = null; hide(); }
    function visibility() { if (document.hidden) dismiss(); }
    // Removing a React subtree need not dispatch pointerout or focusout.
    const observer = new MutationObserver(() => { if (current && !current.isConnected) dismiss(); });
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener("pointerover", over, true);
    document.addEventListener("pointerout", out, true);
    document.addEventListener("focusin", focus, true);
    document.addEventListener("focusout", blur, true);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointermove", move, true);
    document.addEventListener("pointercancel", dismiss, true);
    document.addEventListener("keydown", key, true);
    document.addEventListener("click", click, true);
    document.addEventListener("contextmenu", contextMenu, true);
    document.addEventListener("scroll", dismiss, true);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("blur", dismiss);
    window.addEventListener("resize", dismiss);
    return () => {
      observer.disconnect();
      dismiss();
      document.removeEventListener("pointerover", over, true);
      document.removeEventListener("pointerout", out, true);
      document.removeEventListener("focusin", focus, true);
      document.removeEventListener("focusout", blur, true);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointermove", move, true);
      document.removeEventListener("pointercancel", dismiss, true);
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("click", click, true);
      document.removeEventListener("contextmenu", contextMenu, true);
      document.removeEventListener("scroll", dismiss, true);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("resize", dismiss);
      hint.remove();
    };
  }, []);
  return null;
}
