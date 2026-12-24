const key = "cage-brand-icon";
export const brandIcons = ["cage", "claude"];

export function readBrandIcon(storage = globalThis.localStorage) {
  try {
    const value = storage?.getItem(key);
    return brandIcons.includes(value) ? value : "cage";
  } catch {
    return "cage";
  }
}

export function writeBrandIcon(value, storage = globalThis.localStorage) {
  const next = brandIcons.includes(value) ? value : "cage";
  try {
    storage?.setItem(key, next);
  } catch {
    /* Keep the in-memory choice when storage is unavailable. */
  }
  globalThis.dispatchEvent?.(new Event("cage-brand-icon"));
  return next;
}
