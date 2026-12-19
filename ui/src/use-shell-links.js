import { useEffect, useState } from "react";
import { retainedLinks, shellCatalog, watchShellMatches } from "./shell-sessions.mjs";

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
  // Replay unseen shells during discovery so a generated OSC name survives
  // even when the initial prompt has scrolled out of the history buffer.
  const restoreTitles = new Set(available.filter(shell => shell.title === undefined &&
    candidates.some(session => session.workspace === shell.workspace && checking.has(session.id)))
    .map(shell => shell.id));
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
  return { links, checking, restoreTitles };
}
