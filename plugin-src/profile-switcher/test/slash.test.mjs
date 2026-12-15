// profile-switcher: TUI /profile slash routing (pure).
// Run: node --test plugin-src/profile-switcher/test/

import assert from "node:assert/strict";
import test from "node:test";

import { routeProfileSlash } from "../slash.ts";

test("empty input opens the picker", () => {
  assert.deepEqual(routeProfileSlash(undefined), { action: "picker" });
  assert.deepEqual(routeProfileSlash(""), { action: "picker" });
  assert.deepEqual(routeProfileSlash("   "), { action: "picker" });
  assert.deepEqual(routeProfileSlash("/profile"), { action: "picker" });
  assert.deepEqual(routeProfileSlash("profile"), { action: "picker" });
});

test("bare profile names and set <name> switch directly", () => {
  assert.deepEqual(routeProfileSlash("beta"), {
    action: "switch",
    name: "beta",
  });
  assert.deepEqual(routeProfileSlash("  /profile   beta  "), {
    action: "switch",
    name: "beta",
  });
  assert.deepEqual(routeProfileSlash("set beta"), {
    action: "switch",
    name: "beta",
  });
  assert.deepEqual(routeProfileSlash("/profile set beta"), {
    action: "switch",
    name: "beta",
  });
});

test("list and current forward to the server-owned command", () => {
  assert.deepEqual(routeProfileSlash("list"), {
    action: "forward",
    text: "list",
  });
  assert.deepEqual(routeProfileSlash("current"), {
    action: "forward",
    text: "current",
  });
  assert.deepEqual(routeProfileSlash("/profile list"), {
    action: "forward",
    text: "list",
  });
  assert.deepEqual(routeProfileSlash("  profile current  "), {
    action: "forward",
    text: "current",
  });
});

test("lone lifecycle verbs forward so the server answers with its usage", () => {
  for (const verb of ["new", "edit", "rm"]) {
    assert.deepEqual(routeProfileSlash(verb), {
      action: "forward",
      text: verb,
    });
    assert.deepEqual(routeProfileSlash("/profile " + verb), {
      action: "forward",
      text: verb,
    });
  }
  // The explicit form still switches to a profile that happens to be named
  // like a lifecycle verb.
  assert.deepEqual(routeProfileSlash("set new"), {
    action: "switch",
    name: "new",
  });
});

test("malformed text forwards so the server answers with its usage line", () => {
  assert.deepEqual(routeProfileSlash("set"), {
    action: "forward",
    text: "set",
  });
  assert.deepEqual(routeProfileSlash("set a b"), {
    action: "forward",
    text: "set a b",
  });
  assert.deepEqual(routeProfileSlash("list extra"), {
    action: "forward",
    text: "list extra",
  });
  assert.deepEqual(routeProfileSlash("current x"), {
    action: "forward",
    text: "current x",
  });
});
