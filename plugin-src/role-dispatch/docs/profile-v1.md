# Profile schema v1

A profile is a strict JSON document in `profiles/<name>/profile.json`. The
validator rejects unknown keys rather than guessing, so a typo fails loudly.

## Top level

| Key | Required | Rules |
| --- | --- | --- |
| `version` | yes | the literal number `1` |
| `name` | yes | non-empty string; should match the profile directory |
| `roles` | yes | non-empty plain object of role name -> role object |
| `defaultRole` | yes | one of the role names |
| `escalation` | no | array of unique role names, all present; `[]` is allowed |

Unknown top-level keys are rejected. Strings are trimmed. A single-role
profile is valid.

## Role object

| Key | Required | Rules |
| --- | --- | --- |
| `description` | yes | non-empty string |
| `model` | yes | non-empty string `<provider>/<model>` with an optional trailing `#variant` |
| `tags` | no | array of non-empty strings |

The model provider may contain spaces (for example `my provider/model`). The
model segment may contain further slashes. A variant is the text after the
last `#` and must be non-empty with no `/` or `#`. Unknown role keys are
rejected.

Validation fails when any role, the default role, or the ladder is unusable;
all errors are reported together.

## Example: two roles with a ladder

```json
{
  "version": 1,
  "name": "team",
  "roles": {
    "builder": {
      "description": "Implements the change.",
      "model": "provider/model"
    },
    "reviewer": {
      "description": "Checks the change.",
      "model": "provider/model#variant"
    }
  },
  "defaultRole": "builder",
  "escalation": ["builder", "reviewer"]
}
```

## Escalation

The ladder is an optional ordered list of role names. Every entry must be a
role defined in the same profile, and duplicates are rejected. An empty array
is valid and behaves like an absent ladder: the role table shows no ladder and
the injection omits the one-rung escalation rule.

## One-role profiles

A profile with one role is valid. It has no ladder in practice: the injected
text says to use the default role for every delegation, and it never prints an
escalation rule.

## Validation

Use the package CLI (no dependencies):

```bash
node bin/validate-profile.mjs <file|dir> [...]
```

A directory is scanned for a direct `profile.json` and `*/profile.json`. Each
file is validated with the same code the plugin uses. Output is one line per
file (`ok <path>` or `bad <path>: <errors>`); `--quiet` prints only failures,
and `--json` emits `{ "files": [{ "path", "ok", "errors" }] }`. The exit code
is 1 when any file is invalid.

## Migration from roles.json

This package does not generate profiles. A source config that uses the older
`roles.json` document can ship its own converter; one such converter in the
source config maps roles, the default agent's role, and the escalation ladder
into this schema. Roles with an empty model are omitted, because v1 requires a
model for every role; only dispatchable roles should appear in the table.
