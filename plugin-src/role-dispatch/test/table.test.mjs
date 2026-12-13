// Role-table tests: default first, one-role profile without a ladder or
// escalation advice, the 12-role cap, the line cap, description truncation,
// and the guarantee that no model ids or provider names are printed.

import { test } from "node:test";
import assert from "node:assert/strict";

import { renderRoleLines, renderRoleTable } from "../src/role-table.js";

function role(description = "Does the work.") {
  return { description, model: "provider/model" };
}

function makeProfile(roles, defaultRole, escalation) {
  const profile = { version: 1, name: "team", roles, defaultRole };
  if (escalation !== undefined) profile.escalation = escalation;
  return profile;
}

function rows(lines) {
  return lines.filter((line) => line.startsWith("- "));
}

test("one role renders no ladder and no escalation advice", () => {
  const text = renderRoleTable(
    makeProfile({ solo: role("Does the work end to end.") }, "solo"),
  );
  assert.deepEqual(text.split("\n"), [
    "Roles (profile team):",
    "- solo (default): Does the work end to end.",
  ]);
  assert.equal(/escalat/i.test(text), false);
});

test("default role is listed first, then the rest", () => {
  const lines = renderRoleLines(
    makeProfile(
      {
        planner: role("Splits the work."),
        builder: role("Implements the change."),
        reviewer: role("Checks the change."),
      },
      "builder",
      ["builder", "reviewer", "planner"],
    ),
  );
  assert.ok(lines[0].startsWith("Roles (profile team):"));
  assert.ok(lines[1].startsWith("- builder (default):"));
  const plannerIndex = lines.findIndex((line) => line.startsWith("- planner:"));
  const reviewerIndex = lines.findIndex((line) => line.startsWith("- reviewer:"));
  assert.ok(plannerIndex > 1 && reviewerIndex > plannerIndex);
  assert.equal(lines.at(-1), "escalation: builder -> reviewer -> planner");
});

test("caps roles at 12 with an overflow line", () => {
  const roles = {};
  for (let index = 0; index < 15; index += 1) roles["role" + index] = role();
  const lines = renderRoleLines(makeProfile(roles, "role0", ["role0", "role1"]));
  assert.equal(rows(lines).length, 12);
  assert.ok(lines.includes("+3 more roles"));
  assert.ok(lines[1].startsWith("- role0 (default):"));
});

test("maxRoles option lowers the cap", () => {
  const lines = renderRoleLines(
    makeProfile({ a: role(), b: role(), c: role() }, "a", []),
    { maxRoles: 2 },
  );
  assert.equal(rows(lines).length, 2);
  assert.ok(lines.includes("+1 more roles"));
});

test("never exceeds maxLines, dropping trailing roles first", () => {
  const roles = {};
  for (let index = 0; index < 12; index += 1) roles["role" + index] = role();
  const profile = makeProfile(roles, "role0", ["role0", "role1", "role2"]);
  const lines = renderRoleLines(profile, { maxLines: 5 });
  assert.equal(lines.length, 5);
  assert.ok(lines[0].startsWith("Roles"));
  assert.ok(lines[1].startsWith("- role0 (default):"));

  const single = renderRoleLines(profile, { maxLines: 1 });
  assert.deepEqual(single, ["Roles (profile team):"]);
});

test("truncates descriptions to maxDescription including the ellipsis", () => {
  const text = renderRoleTable(
    makeProfile({ a: role("x".repeat(100)) }, "a"),
    { maxDescription: 20 },
  );
  const line = text.split("\n")[1];
  assert.equal(line, "- a (default): " + "x".repeat(17) + "...");
  assert.equal(line.length, "- a (default): ".length + 20);
});

test("prints no model ids or provider names", () => {
  const text = renderRoleTable(
    makeProfile(
      { builder: role("Implements."), reviewer: role("Reviews.") },
      "builder",
      ["builder", "reviewer"],
    ),
  );
  assert.equal(text.includes("provider"), false);
  assert.equal(text.includes("provider/model"), false);
  assert.equal(text.includes("model"), false);
});

test("empty or malformed profiles render nothing", () => {
  assert.equal(renderRoleTable(null), "");
  assert.equal(renderRoleTable({}), "");
  assert.equal(renderRoleLines({ roles: {}, defaultRole: "x" }).length, 0);
});
