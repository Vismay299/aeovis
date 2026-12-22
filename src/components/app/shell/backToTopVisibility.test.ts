// qa05-5: at 390px the Back to top button floated over card values while
// the reader scrolled down. On narrow screens it now shows only on the way
// back up (or at the very end).
import test from "node:test";
import assert from "node:assert/strict";
import { backToTopShown } from "./backToTopVisibility.ts";

const base = { threshold: 640, wasShown: false, atEnd: false };

test("hidden above the threshold on every width", () => {
  for (const narrow of [true, false]) {
    assert.equal(backToTopShown({ ...base, narrow, top: 200, previousTop: 900 }), false);
  }
});

test("wide screens show it past the threshold whichever way the reader scrolls", () => {
  assert.equal(backToTopShown({ ...base, narrow: false, top: 1200, previousTop: 1000 }), true);
  assert.equal(backToTopShown({ ...base, narrow: false, top: 1000, previousTop: 1200 }), true);
});

test("narrow screens hide it scrolling down and show it scrolling up or at the end", () => {
  assert.equal(backToTopShown({ ...base, narrow: true, top: 1200, previousTop: 1000 }), false);
  assert.equal(backToTopShown({ ...base, narrow: true, top: 1000, previousTop: 1200 }), true);
  assert.equal(
    backToTopShown({ ...base, narrow: true, top: 1200, previousTop: 1000, atEnd: true }),
    true
  );
  assert.equal(
    backToTopShown({ ...base, narrow: true, top: 1200, previousTop: 1200, wasShown: true }),
    true,
    "no movement keeps the last state"
  );
});
