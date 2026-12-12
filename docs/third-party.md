# Third-party content

Vendored material copied verbatim into this repository, with the upstream
revision it came from. Vendored files are never edited in place: change them
upstream first, then re-vendor at a new pinned commit.

| Name | Upstream | Pinned commit | License | Purpose | Vendored directory |
| --- | --- | --- | --- | --- | --- |
| research-lab-notebook | https://github.com/osteele/agent-skills | 90d680724f08546988a07669e924b98766f64c1c | MIT (Oliver Steele) | Research lab notebook skill | skills/research-lab-notebook/ |

## research-lab-notebook

- Upstream path: `skills/research-lab-notebook/`
- Copied at the commit above, whole folder including `references/`,
  `assets/`, `scripts/`, and `agents/`.
- Upstream license: MIT, Copyright (c) 2026 Oliver Steele (see the upstream
  `LICENSE`).

`scripts/validate-config.mjs` carries a `VENDORED_SKILL_DIRS` constant listing
the directories above. Vendored skill directories are exempt from the
authored-description check and the ASCII-only check because verbatim upstream
text cannot satisfy them; every other validator check still applies. That
constant is the code source of truth - add a new vendored skill to both files.
