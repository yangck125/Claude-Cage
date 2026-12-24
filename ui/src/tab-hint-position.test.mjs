import assert from "node:assert/strict";
import { test } from "node:test";
import { tabHintPosition } from "./tab-hint-position.mjs";

const viewport = { width: 1200, height: 800 };
const tip = { width: 180, height: 34 };
const box = { left: 10, right: 210, top: 100, bottom: 130, width: 200, height: 30 };

test("tabHintPosition anchors below-right of the resting pointer and moves with new hover positions", () => {
  const first = tabHintPosition({ x: 80, y: 115 }, tip, viewport, box);
  const second = tabHintPosition({ x: 165, y: 122 }, tip, viewport, box);
  assert.deepEqual(first, { left: 92, top: 133 });
  assert.deepEqual(second, { left: 177, top: 140 });
  assert.notDeepEqual(first, second);
});

test("tabHintPosition clamps to viewport edges and flips above cursor near the bottom", () => {
  const rightEdge = tabHintPosition({ x: 1150, y: 20 }, tip, viewport, box);
  assert.equal(rightEdge.left, 1200 - 180 - 8);
  assert.equal(rightEdge.top, 38);

  const bottomEdge = tabHintPosition({ x: 100, y: 780 }, tip, viewport, box);
  assert.equal(bottomEdge.left, 112);
  assert.equal(bottomEdge.top, 780 - 34 - 10);
});

test("tabHintPosition falls back to element bounds when opened via keyboard focus", () => {
  const keyboard = tabHintPosition(null, tip, viewport, box);
  assert.deepEqual(keyboard, { left: 20, top: 138 });
});
