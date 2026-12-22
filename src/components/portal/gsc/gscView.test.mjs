import test from "node:test";
import assert from "node:assert/strict";
import {
  friendlyCallbackError,
  pageDescription,
  topQueries,
  weightedAveragePosition,
} from "./gscView.js";

test("average position is weighted by impressions, not by row count", () => {
  const rows = [
    { query: "a", impressions: 90, position: 2, clicks: 5 },
    { query: "b", impressions: 10, position: 40, clicks: 0 },
  ];
  // A simple mean would be 21; Google's definition gives 5.8.
  assert.equal(weightedAveragePosition(rows), (2 * 90 + 40 * 10) / 100);
});

test("rows without impressions or position carry no weight", () => {
  assert.equal(
    weightedAveragePosition([
      { impressions: 0, position: 50 },
      { impressions: 4, position: 0 },
      { impressions: 2, position: 3 },
    ]),
    3,
  );
  assert.equal(weightedAveragePosition([]), null);
  assert.equal(weightedAveragePosition(null), null);
});

test("the headline average agrees with the per-query positions", () => {
  const rows = [
    { query: "brand", impressions: 100, position: 4, clicks: 10 },
    { query: "brand", impressions: 20, position: 4, clicks: 2 },
    { query: "zebra blinds", impressions: 30, position: 30, clicks: 0 },
  ];
  const queries = topQueries(rows);
  assert.equal(queries[0].query, "brand");
  assert.equal(queries[0].position, 4);
  assert.equal(queries[0].clicks, 12);
  const fromQueries =
    queries.reduce((sum, q) => sum + q.position * q.impressions, 0) /
    queries.reduce((sum, q) => sum + q.impressions, 0);
  assert.equal(weightedAveragePosition(rows), fromQueries);
});

test("callback errors never show raw provider codes or URL text", () => {
  const raw = "Google authorization error: invalid_grant";
  const friendly = friendlyCallbackError(raw);
  assert.ok(!friendly.includes("invalid_grant"));
  assert.match(friendly, /try connecting again/);
  assert.equal(friendlyCallbackError("<script>alert(1)</script>"), friendlyCallbackError("anything"));
  assert.match(friendlyCallbackError("Google authorization was cancelled."), /cancelled the Google sign-in/);
  assert.match(friendlyCallbackError("Your login session expired. Please sign in again."), /Sign in again/);
  assert.equal(friendlyCallbackError(""), "");
});

test("the page subtitle follows the connection state", () => {
  assert.match(pageDescription({ connected: false, isOwner: true }), /^Connect your own Google account/);
  assert.doesNotMatch(pageDescription({ connected: true, isOwner: true }), /Connect your own/);
  assert.match(pageDescription({ connected: false, isOwner: false }), /workspace owner/);
});
