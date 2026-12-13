// Command parser and formatter tests: pick/list/current/use/bare/error plus
// picker and list formatting with width truncation.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  formatProfilePickList,
  formatRolesList,
  parseRolesCommand,
} from "../src/command.js";

test("empty or blank input opens the picker", () => {
  assert.deepEqual(parseRolesCommand(""), { kind: "pick" });
  assert.deepEqual(parseRolesCommand("   "), { kind: "pick" });
  assert.deepEqual(parseRolesCommand(null), { kind: "pick" });
});

test("list and current parse exactly", () => {
  assert.deepEqual(parseRolesCommand("list"), { kind: "list" });
  assert.deepEqual(parseRolesCommand("  current  "), { kind: "current" });
});

test("use <name> and a bare name switch", () => {
  assert.deepEqual(parseRolesCommand("use team"), { kind: "use", name: "team" });
  assert.deepEqual(parseRolesCommand("  use   team  "), { kind: "use", name: "team" });
  assert.deepEqual(parseRolesCommand("solo"), { kind: "use", name: "solo" });
});

test("malformed input reports an error", () => {
  assert.equal(parseRolesCommand("use").kind, "error");
  assert.match(parseRolesCommand("use").message, /missing profile name/);
  assert.match(parseRolesCommand("use a b").message, /one profile name/);
  assert.match(parseRolesCommand("list extra").message, /takes no arguments/);
  assert.match(parseRolesCommand("current extra").message, /takes no arguments/);
  assert.match(parseRolesCommand("a b").message, /too many arguments/);
});

test("pick list marks the active profile", () => {
  assert.deepEqual(formatProfilePickList(["team", "solo"], "team"), [
    "* team (active)",
    "  solo",
  ]);
  assert.deepEqual(formatProfilePickList(["team"], null), ["  team"]);
});

test("pick list truncates to width", () => {
  const lines = formatProfilePickList(["a-very-long-profile-name"], "a-very-long-profile-name", 10);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].length, 10);
  assert.equal(lines[0].endsWith("..."), true);
  assert.equal(lines[0].startsWith("* "), true);
});

test("roles list is compact and width-aware", () => {
  assert.equal(
    formatRolesList(["team", "solo"], "team"),
    "Profiles: team (active), solo",
  );
  const truncated = formatRolesList(["team", "solo"], "team", 20);
  assert.equal(truncated.length, 20);
  assert.equal(truncated.endsWith("..."), true);
});

test("formatters tolerate empty or malformed input", () => {
  assert.deepEqual(formatProfilePickList(null, null), ["(no profiles)"]);
  assert.deepEqual(formatProfilePickList([], ""), ["(no profiles)"]);
  assert.equal(formatRolesList(undefined, null), "Profiles: (none)");
  assert.equal(formatRolesList(["  team  ", "team", 3], "team"), "Profiles: team (active)");
});
