import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { claudeActivityAge, parseTimestampMs, reconcileActivityTimes, reconcileExitingShells, retainedLinks, shellCatalog, watchShellMatches } from "./shell-sessions.mjs";
import { readLocal } from "./workspace-state.mjs";

// The PTY can outlive the Mac app, and its bounded replay can lose the last
// title. Keep only the label, scoped to this host, environment and live PTY.
export function useShellTitles(tabs, scope, states) {
  const key = scope && "cage-shell-titles:" + scope;
  const cached = useMemo(() => key ? readLocal(key, {}) : {}, [key]);
  const titles = {};
  const saved = {};
  for (const tab of tabs) {
    if (tab.terminalKind !== "shell" || tab.closed || tab.cli_session_id) continue;
    const id = tab.sessionId;
    const previous = !tab.incognito && cached[id];
    const title = states[id]?.title ?? (typeof previous === "string" ? previous : undefined);
    titles[id] = title;
    if (!tab.incognito && (title || states[id]?.title === "")) saved[id] = title || "";
  }
  const snapshot = JSON.stringify(saved);
  useEffect(() => {
    if (!key) return;
    try {
      if (snapshot === "{}") localStorage.removeItem(key);
      else localStorage.setItem(key, snapshot);
    } catch { /* Terminal replay works without persistent storage. */ }
  }, [key, snapshot]);
  return titles;
}

export function useShellLinks(tabs, sessions, connection, claudeTitles) {
  const catalog = { connection, ...shellCatalog(tabs, sessions, claudeTitles) };
  const [resolved, setResolved] = useState(null);
  const links = retainedLinks(catalog, resolved);
  const assigned = new Set(links.values());
  const pending = catalog.sessions.filter(session => !links.has(session.id));
  const available = catalog.shells.filter(shell => !assigned.has(shell.id) &&
    pending.some(session => session.workspace === shell.workspace));
  const candidates = pending.filter(session => available.some(shell => shell.workspace === session.workspace));
  const lookup = available.length ? JSON.stringify({ shells: available, sessions: candidates }) : "";
  // A running Claude session may already have a row for its host shell.
  // Publish a separate row only after the initial prompt checks settle.
  const checked = resolved?.connection === connection ? resolved?.checked : undefined;
  const checking = new Set(candidates.filter(session => !checked?.has(session.id)).map(session => session.id));
  useEffect(() => {
    if (resolved && (resolved.connection !== connection || resolved.links.size !== links.size)) {
      setResolved({ connection, links, checked });
    }
  }, [resolved, connection, links, checked]);
  useEffect(() => {
    if (!lookup) return;
    const snapshot = JSON.parse(lookup);
    return watchShellMatches(snapshot, matches => {
      setResolved(previous => {
        const updated = new Map(previous?.connection === connection ? previous.links : []);
        for (const [session, shell] of matches) updated.set(session, shell);
        return { connection, links: updated, checked: new Set(snapshot.sessions.map(session => session.id)) };
      });
    });
  }, [lookup, connection]);
  return { links, checking };
}

export function useExitingClaudeShells(tabs, sessions, links, connection, syncSessions) {
  const stateRef = useRef(null);
  const [, setTick] = useState(0);
  const [syncToken, setSyncToken] = useState(0);
  const next = reconcileExitingShells(stateRef.current, tabs, sessions, links, connection);
  useLayoutEffect(() => {
    stateRef.current = next;
    if (next.exited) setSyncToken(value => value + 1);
  });
  const earliestExpiry = next.exiting.reduce((min, entry) => Math.min(min, entry.until), Infinity);
  useEffect(() => {
    if (!Number.isFinite(earliestExpiry)) return;
    const delay = Math.max(0, earliestExpiry - Date.now());
    const timer = setTimeout(() => setTick(value => value + 1), delay);
    return () => clearTimeout(timer);
  }, [earliestExpiry]);
  useEffect(() => {
    if (!syncToken || !syncSessions) return;
    const first = setTimeout(() => syncSessions(), 250);
    const retry = setTimeout(() => {
      if (stateRef.current?.exiting?.length) syncSessions();
    }, 1200);
    return () => { clearTimeout(first); clearTimeout(retry); };
  }, [syncToken, syncSessions]);
  return next.exiting;
}

export function useClaudeActivityAges(tabs, scope, visible, sessionsByID, linkedShells) {
  const storageKey = scope && "cage-claude-activity:" + scope;
  const cached = useMemo(() => storageKey ? readLocal(storageKey, {}) : {}, [storageKey]);
  const stateRef = useRef({ key: storageKey, map: cached });
  const [now, setNow] = useState(() => Date.now());
  const currentMap = stateRef.current.key === storageKey ? stateRef.current.map : cached;
  const entries = [];
  for (const tab of tabs) {
    if (tab.kind !== "terminal" || tab.closed) continue;
    const session = sessionsByID.get(tab.cli_session_id) || linkedShells.get(tab.id);
    const key = tab.cli_session_id ? `session:${tab.cli_session_id}` : tab.sessionId || tab.id;
    entries.push({ key, tabId: tab.id, status: tab.claudeStatus, seedAt: parseTimestampMs(session?.updated_at) });
  }
  const hasActive = entries.some(entry => Boolean(entry.status));
  const reconciled = reconcileActivityTimes(currentMap, entries, now);
  useLayoutEffect(() => {
    const scopeChanged = stateRef.current.key !== storageKey;
    stateRef.current = { key: storageKey, map: reconciled.map };
    if (!storageKey || (!reconciled.changed && !scopeChanged)) return;
    try {
      const snapshot = JSON.stringify(reconciled.map);
      if (snapshot === "{}") localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, snapshot);
    } catch { /* In-memory tracking still works without persistent storage. */ }
  });
  useEffect(() => {
    if (!hasActive || !visible) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, [hasActive, visible]);
  const ages = new Map();
  for (const entry of entries) {
    if (!entry.status) continue;
    const at = reconciled.map[entry.key]?.at;
    if (Number.isFinite(at)) ages.set(entry.tabId, claudeActivityAge(now - at));
  }
  return ages;
}
