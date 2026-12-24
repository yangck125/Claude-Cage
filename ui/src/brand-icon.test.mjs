import assert from "node:assert/strict";
import test from "node:test";
import { readBrandIcon, writeBrandIcon } from "./brand-icon.mjs";

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: key => data.has(key) ? data.get(key) : null,
    setItem: (key, value) => data.set(key, String(value)),
  };
}

test("brand icon defaults to the Cage logo and only accepts the Claude choice", () => {
  const storage = memoryStorage();
  assert.equal(readBrandIcon(storage), "cage");
  assert.equal(writeBrandIcon("claude", storage), "claude");
  assert.equal(readBrandIcon(storage), "claude");
  assert.equal(writeBrandIcon("other", storage), "cage");
  assert.equal(readBrandIcon(memoryStorage({ "cage-brand-icon": "nope" })), "cage");
});
