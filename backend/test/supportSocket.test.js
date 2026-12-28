// SCRUM-80: unit tests for the pure helpers of the support WebSocket (no server needed)
const test = require("node:test");
const assert = require("node:assert/strict");
const { isAllowedOrigin, pathOf, createRateLimiter } = require("../support/supportSocket");

test("WebSocket origin check: only the configured frontend origins", () => {
  const allowed = ["http://localhost:5173", "http://localhost:4173"];
  assert.equal(isAllowedOrigin("http://localhost:5173", allowed), true);
  assert.equal(isAllowedOrigin("http://evil.example", allowed), false);
  assert.equal(isAllowedOrigin(undefined, allowed), false);
});

test("WebSocket path is read without the query string", () => {
  assert.equal(pathOf("/support/ws?x=1"), "/support/ws");
  assert.equal(pathOf("/other"), "/other");
});

test("rate limiter allows N events per window and recovers afterwards", () => {
  let now = 0;
  const allow = createRateLimiter({ events: 3, windowMs: 1000 }, () => now);
  assert.deepEqual([allow(), allow(), allow(), allow()], [true, true, true, false]);
  now = 1000;
  assert.equal(allow(), true);
});
