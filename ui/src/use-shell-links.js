import { useEffect, useState } from "react";
import { matchShells, retainedLinks, shellCatalog } from "./shell-sessions.mjs";

export function useShellLinks(tabs, sessions, connection) {
  const catalog = { connection, ...shellCatalog(tabs, sessions) };
  const [resolved, setResolved] = useState(null);
  const links = retainedLinks(catalog, resolved);
  const assigned = new Set(links.values());
  const pending = catalog.sessions.filter(session => !links.has(session.id));
  const available = catalog.shells.filter(shell => !assigned.has(shell.id) &&
    pending.some(session => session.workspace === shell.workspace));
  const candidates = pending.filter(session => available.some(shell => shell.workspace === session.workspace));
  const lookup = available.length ? JSON.stringify({ shells: available, sessions: candidates }) : "";
  // A running Claude session may already have a row for its host shell.
  // Publish a separate row only after its first lookup has settled.
  const checked = resolved?.connection === connection ? resolved?.checked : undefined;
  const checking = new Set(candidates.filter(session => !checked?.has(session.id)).map(session => session.id));
  useEffect(() => {
    if (resolved && (resolved.connection !== connection || resolved.links.size !== links.size)) {
      setResolved({ connection, links, checked });
    }
  }, [resolved, connection, links, checked]);
  useEffect(() => {
    if (!lookup) return;
    const controller = new AbortController();
    const snapshot = JSON.parse(lookup);
    matchShells(snapshot, controller.signal).then(matches => {
      if (controller.signal.aborted) return;
      setResolved(previous => {
        const updated = new Map(previous?.connection === connection ? previous.links : []);
        for (const [session, shell] of matches) updated.set(session, shell);
        return { connection, links: updated, checked: new Set(snapshot.sessions.map(session => session.id)) };
      });
    });
    return () => controller.abort();
  }, [lookup, connection]);
  return { links, checking };
}
