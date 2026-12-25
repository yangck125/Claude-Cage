import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");

test("the Russian and English mobile catalogs cover mobile labels and preserve interpolation", () => {
  const args = message => (message.match(/\{\d+\}/g) || []).sort();
  const files = readdirSync(new URL("./mobile-cli/", import.meta.url)).filter(file => /\.(jsx|mjs)$/.test(file));
  for (const locale of ["ru", "en-US"]) {
    const mobile = JSON.parse(read(`./mobile-cli/${locale}.json`));
    const desktop = JSON.parse(read(`./locales/${locale}.json`));
    const catalog = { ...desktop, ...mobile };
    for (const [source, value] of Object.entries(mobile)) {
      assert.ok(value.trim(), `${locale}: ${source}`);
      assert.doesNotMatch(value, /\p{Script=Han}/u, `${locale}: ${source}`);
      assert.deepEqual(args(value), args(source), `${locale}: ${source}`);
    }
    for (const file of files) {
      for (const [, literal] of read("./mobile-cli/" + file).matchAll(/\bmobileText\(("(?:[^"\\]|\\.)*")/g)) {
        const source = JSON.parse(literal);
        assert.ok(catalog[source], `${locale}: ${file}: ${source}`);
      }
    }
  }
});
