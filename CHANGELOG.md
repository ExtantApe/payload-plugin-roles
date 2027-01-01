# Changelog

## Unreleased

- Shorter help text on per-site role names.

## 0.2.0 - 2026-12-31

**Security release. Upgrading alone is not enough: add `roles.hooks.atLeast` to every collection you write-gate with `access.atLeast`.**

- In 0.1.1 and earlier, `access.atLeast` did not limit `create`, or the new value on `update`. Someone with the role on one site and a lower role on another could create or move content onto the other site.
- `access.atLeast` now refuses a site named in the incoming data.
- New `roles.hooks.atLeast` checks the site a row is on and the site it is moving to, and refuses a row with no site. Without it, a site can still be filled in after access runs (the selected-site cookie, a duplicate, a restored version or a draft with no site), and a row shared by two sites can be edited or lose a site.
- On a `hasMany` site field, writing a row now needs the role on every site it names.
