// Profile schema v1 tests: valid solo/team documents and the strict
// rejections (unknown keys, missing or bad defaultRole, ladder problems, bad
// model refs, empty roles, tags shape).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { PROFILE_VERSION, validateProfile } from "../src/profile-schema.js";

function role(description = "Does the work.", extra = {}) {
  return { description, model: "provider/model", ...extra };
}

function soloProfile(overrides = {}) {
  return {
    version: 1,
    name: "solo",
    roles: { solo: role("Does the work end to end.") },
    defaultRole: "solo",
    ...overrides,
  };
}

function teamProfile(overrides = {}) {
  return {
    version: 1,
    name: "team",
    roles: {
      builder: role("Implements the change."),
      reviewer: role("Checks the change."),
      planner: role("Splits the work."),
    },
    defaultRole: "builder",
    escalation: ["builder", "reviewer", "planner"],
    ...overrides,
  };
}

function errorText(result) {
  assert.equal(result.ok, false);
  assert.ok(Array.isArray(result.errors));
  return result.errors.join("\n");
}

test("accepts a one-role profile and trims strings", () => {
  const result = validateProfile({
    version: 1,
    name: "  solo  ",
    roles: { solo: { description: "  Does the work.  ", model: " provider/model " } },
    defaultRole: " solo ",
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.profile, {
    version: PROFILE_VERSION,
    name: "solo",
    roles: { solo: { description: "Does the work.", model: "provider/model" } },
    defaultRole: "solo",
  });
});

test("accepts a three-role profile with a ladder and tags", () => {
  const result = validateProfile({
    ...teamProfile(),
    roles: {
      builder: role("Implements the change.", { tags: [" code ", "code"] }),
      reviewer: role("Checks the change."),
      planner: role("Splits the work."),
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.profile.roles.builder.tags, ["code", "code"]);
  assert.deepEqual(result.profile.escalation, ["builder", "reviewer", "planner"]);
});

test("allows an empty escalation ladder", () => {
  const result = validateProfile(teamProfile({ escalation: [] }));
  assert.equal(result.ok, true);
  assert.deepEqual(result.profile.escalation, []);
});

test("rejects an unknown top-level key", () => {
  const text = errorText(validateProfile(soloProfile({ extra: true })));
  assert.match(text, /unknown top-level key "extra"/);
});

test("rejects a missing defaultRole", () => {
  const input = soloProfile();
  delete input.defaultRole;
  const text = errorText(validateProfile(input));
  assert.match(text, /defaultRole must name a role/);
});

test("rejects a defaultRole that is not a role", () => {
  const text = errorText(validateProfile(soloProfile({ defaultRole: "nope" })));
  assert.match(text, /defaultRole "nope" is not a role/);
});

test("rejects duplicate ladder entries", () => {
  const text = errorText(
    validateProfile(teamProfile({ escalation: ["builder", "reviewer", "builder"] })),
  );
  assert.match(text, /escalation\[2\] "builder" is a duplicate/);
});

test("rejects unknown ladder entries", () => {
  const text = errorText(validateProfile(teamProfile({ escalation: ["builder", "ghost"] })));
  assert.match(text, /escalation\[1\] "ghost" is not a role/);
});

test("rejects a model without a slash", () => {
  const text = errorText(
    validateProfile(soloProfile({ roles: { solo: role("Does.", { model: "model-only" }) } })),
  );
  assert.match(text, /role "solo" model "model-only" must be "<provider>\/<model>"/);
});

test("rejects empty roles", () => {
  const text = errorText(validateProfile(soloProfile({ roles: {} })));
  assert.match(text, /roles must be a non-empty plain object/);
});

test("rejects an unknown role key", () => {
  const text = errorText(
    validateProfile(soloProfile({ roles: { solo: role("Does.", { power: 1 }) } })),
  );
  assert.match(text, /role "solo" has unknown key "power"/);
});

test("rejects tags that are not an array", () => {
  const text = errorText(
    validateProfile(soloProfile({ roles: { solo: role("Does.", { tags: "fast" }) } })),
  );
  assert.match(text, /role "solo" tags must be an array of non-empty strings/);
});

test("rejects a missing role description", () => {
  const text = errorText(
    validateProfile({ version: 1, name: "solo", roles: { solo: { model: "provider/model" } }, defaultRole: "solo" }),
  );
  assert.match(text, /role "solo" description must be a non-empty string/);
});

test("rejects a wrong version and a non-object profile", () => {
  assert.match(errorText(validateProfile(soloProfile({ version: 2 }))), /version must be 1 \(got 2\)/);
  assert.match(errorText(validateProfile(null)), /profile must be a plain object/);
  assert.match(errorText(validateProfile([])), /profile must be a plain object/);
});

test("accepts a provider with spaces and a variant; rejects an empty variant", () => {
  const ok = validateProfile(
    soloProfile({ roles: { solo: role("Does.", { model: "my provider/model#fast" }) } }),
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.profile.roles.solo.model, "my provider/model#fast");

  const bad = validateProfile(
    soloProfile({ roles: { solo: role("Does.", { model: "provider/model#" }) } }),
  );
  assert.match(errorText(bad), /must end with a non-empty #variant/);
});

test("example profiles validate", () => {
  const solo = JSON.parse(
    readFileSync(new URL("../examples/profiles/solo/profile.json", import.meta.url), "utf8"),
  );
  const team = JSON.parse(
    readFileSync(new URL("../examples/profiles/team/profile.json", import.meta.url), "utf8"),
  );
  const soloResult = validateProfile(solo);
  const teamResult = validateProfile(team);
  assert.equal(soloResult.ok, true);
  assert.equal(teamResult.ok, true);
  assert.equal(soloResult.profile.escalation, undefined);
  assert.deepEqual(teamResult.profile.escalation, ["builder", "reviewer", "planner"]);
});
