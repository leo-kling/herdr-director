// The words for the step, the time left and the estimate of a ticket at work.
import test from "node:test";
import assert from "node:assert/strict";
import { timeWords } from "./director-host.js";

const { estimateWords, leftWords, stepWords, lateWords, isLate } = timeWords;
const pace = { round: 1, step: 3, steps: 5, text: "Tests", left_min: [5, 15], total_min: 25, first_min: 15, late: 0 };

test("the time left is a range in round numbers", () => {
  const words = left_min => leftWords({ pace: { ...pace, left_min } });
  assert.deepEqual([[5, 15], [10, 10], [0, 5], [45, 90], [60, 120], null].map(words),
    ["5 to 15 min left", "About 10 min left", "Under 5 min left", "45 min to 1 h 30 min left", "1 h to 2 h left", ""]);
  assert.equal(leftWords({}), "");
});

test("the step is said in words, and nothing without steps", () => {
  assert.equal(stepWords({ pace }), "Step 3 of 5 · Tests");
  assert.equal(stepWords({ pace: { ...pace, step: 6, text: "" } }), "All 5 steps done");
  assert.equal(stepWords({ pace: { ...pace, step: 0, steps: 0, text: "" } }), "");
  assert.equal(stepWords({}), "");
});

test("the first estimate stands beside the new one", () => {
  const words = fields => estimateWords({ estimate_min: 15, spent_min: 5, ...fields });
  assert.equal(words({}), "15 min");
  assert.equal(words({ pace }), "15 min", "nothing changes before the estimate is passed");
  assert.equal(words({ pace: { ...pace, late: 1 } }), "25 min, first 15 min");
  assert.equal(words({ estimate_min: 40, pace }), "40 min, first 15 min", "the lead gave another one");
  assert.equal(words({ estimate_min: 40, first_estimate: { min: 15, low: 5, high: 30 } }), "40 min, first 15 min");
  assert.equal(words({ spent_min: 65 }), "1 h 5 min / 15 min", "a ticket that is over");
  assert.equal(words({ estimate_min: null }), "");
  assert.ok(isLate({ pace: { ...pace, late: 1 } }) && !isLate({ pace, estimate_min: 1, spent_min: 9 }) && isLate({ estimate_min: 1, spent_min: 9 }));
});

test("one plain line once it takes two and a half times the estimate", () => {
  assert.equal(lateWords({ pace: { ...pace, late: 2 } }), "");
  assert.equal(lateWords({ pace: { ...pace, late: 3 } }), "Takes much longer than planned");
  assert.equal(lateWords({ pace: { ...pace, late: 3 }, estimate_why: { text: "The fixtures are missing" } }), "Takes much longer: The fixtures are missing");
});
