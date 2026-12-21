import { useEffect, useMemo, useState } from "react";
import { retainedLinks, shellCatalog, watchShellMatches } from "./shell-sessions.mjs";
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
