# payload-plugin-roles

Per-site role ladders for multi-tenant [Payload](https://payloadcms.com) sites.

Most sites need a handful of roles per site, where a higher role can do everything a lower one can.
Permission matrices are overkill for that. This plugin gives you:

- **A ladder** of per-site roles, lowest first, e.g. **Member · Author · Curator · Administrator**.
  `atLeast('author')` means Author, Curator or Administrator.
- **Platform roles** (e.g. **Maintainer**) for people who work across every site.
- **Add-on roles** outside the ladder (e.g. "Lab partner") that grant only what you check for them.
- **Per-site role names**: call Curator "Editor" on one site without changing permissions.
- **Access helpers** that return Payload `Where` constraints (`tenant in [...]`), built for
  [`@payloadcms/plugin-multi-tenant`](https://payloadcms.com/docs/plugins/multi-tenant)'s `tenants[].roles` layout.

A role on one site never grants anything on another.

> **Upgrading to 0.2.0 is not enough on its own.** Add `roles.hooks.atLeast` to every collection you
> write-gate. The access rule alone can't stop every write to another site. See
> [Writing](#writing-use-the-access-rule-and-the-hook-together).

## On its own, and with others

**On its own:** `defineRoles` gives you the helpers with no plugin installed at all. `rolesPlugin` only adds per-site role names to your tenants collection and keeps the role system on `config.custom.roles`. Field names default to the multi-tenant plugin's layout, and `fields` changes them.

**Needs:** Payload `^3.80.0` as a peer dependency. No other EXTANT APE plugin is required.

**Works with:**
- **Payload's multi-tenant plugin** (`@payloadcms/plugin-multi-tenant`): its `tenants[].roles` layout is the default, and `roles.options()` fills its role select.

No other plugin reads `config.custom.roles` yet.

**Color Theory:** none needed. It has no screens of its own, and its collections use Payload's standard admin, which takes Color Theory's admin colors when its `applyToAdmin` option is on.

**Family:** It's part of the **Identity** family (a working draft): plugins designed to sit together for accounts and access.

## Install

```bash
npm install @extantape/payload-plugin-roles
```

```ts
import { defineRoles, rolesPlugin } from '@extantape/payload-plugin-roles'

export const roles = defineRoles({
  ladder: [
    { value: 'member', label: 'Member' },
    { value: 'author', label: 'Author' },
    { value: 'curator', label: 'Curator' },
    { value: 'admin', label: 'Administrator' },
  ],
  addOns: [{ value: 'lab', label: 'Lab partner' }],
  platform: [{ value: 'maintainer', label: 'Maintainer' }],
})

export default buildConfig({
  plugins: [
    multiTenantPlugin({
      tenantsArrayField: { rowFields: [{ name: 'roles', type: 'select', hasMany: true, options: roles.options() }] },
      userHasAccessToAllTenants: (user) => roles.isPlatform(user, 'maintainer'),
    }),
    rolesPlugin(roles), // adds "Role names on this site" to the tenants collection
  ],
})
```

## Helpers

| Helper | |
|---|---|
| `roles.atLeast('curator')` | `['curator', 'admin']` |
| `roles.sites(user, 'author')` | Site IDs where the user is Author or higher |
| `roles.has(user, site, 'curator', { platformRole: 'maintainer' })` | Curator or higher there (maintainers pass) |
| `roles.highest(user, site)` | The user's top ladder role on a site |
| `roles.isPlatform(user, 'maintainer')` | Platform role check |
| `roles.access.atLeast('curator', { platformRole: 'maintainer' })` | A Payload `Access`: `true` for maintainers, else `{ tenant: { in: [...] } }` |
| `roles.hooks.atLeast('curator', { platformRole: 'maintainer' })` | A `beforeChange` hook: the user must be Curator or higher on the row's site, before and after the save |
| `roles.label(role, site.roleLabels)` / `roles.options(aliases)` | Names and select options, with per-site names |

## Writing: use the access rule and the hook together

Payload applies a `Where` to the rows that already exist. It doesn't apply it to `create`, or to the
new value on `update`, so a `Where` alone lets an Author on one site create on another site where
they are only a Member. `access.atLeast` refuses a site named in the incoming data, but a site can
also be filled in after access runs (a field default such as the multi-tenant plugin's selected
site, or a duplicate). Add the hook to every collection you write-gate:

```ts
const who = { platformRole: 'maintainer' }

export const Posts: CollectionConfig = {
  slug: 'posts',
  access: {
    create: roles.access.atLeast('author', who),
    update: roles.access.atLeast('author', who),
    delete: roles.access.atLeast('curator', who),
  },
  hooks: { beforeChange: [roles.hooks.atLeast('author', who)] },
  fields: [/* ... */],
}
```

The hook checks the site the row is on and the site it is moving to, and refuses a row with no site.
The hook doesn't check requests with no user, so keep an access rule on the collection. It does
check server code that passes a signed-in user, `overrideAccess` included.

If your site field takes several sites (`hasMany`), the hook and the access rule need the role on
every site named. So someone who has it on only one site of a shared row can't save that row from
the admin panel, which sends every site back.

If `create` and `update` need different roles, the hook takes the lower one and access covers the
rest, or write one hook per operation.

Field names default to the multi-tenant plugin's (`tenants`, `tenant`, `roles`) and `platformRoles`;
change them with `fields`.

## License

MIT
