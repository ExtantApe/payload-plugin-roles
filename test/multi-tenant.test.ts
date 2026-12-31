import { mongooseAdapter } from '@payloadcms/db-mongodb'
import { configToSchema } from '@payloadcms/graphql'
import { multiTenantPlugin } from '@payloadcms/plugin-multi-tenant'
import { MongoMemoryReplSet } from 'mongodb-memory-server'
import { createRequire } from 'node:module'
import { buildConfig, createLocalReq, getPayload, type Payload, type Plugin } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { defineRoles } from '../src/index.js'

// Loaded the way Node loads it for @payloadcms/graphql: graphql refuses a schema built by a second copy.
const { graphql } = createRequire(import.meta.url)('graphql') as typeof import('graphql')

// Payload's real multi-tenant plugin, made-up sites and example.com people.
type Doc = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const roles = defineRoles({
  ladder: [{ value: 'member', label: 'Member' }, { value: 'author', label: 'Author' }],
  platform: [{ value: 'maintainer', label: 'Maintainer' }],
})
const write = roles.access.atLeast('author', { platformRole: 'maintainer' })
const onSite = roles.hooks.atLeast('author', { platformRole: 'maintainer' })

let mongo: MongoMemoryReplSet
let payload: Payload
let a: string, b: string
let author: Doc, maintainer: Doc
const as = (u: Doc) => ({ user: { ...u, collection: 'users' } as never, overrideAccess: false as const })
const create = (collection: string, data: Doc, u: Doc) => payload.create({ collection: collection as never, data: data as never, depth: 0, ...as(u) }) as Promise<Doc>
const count = async (collection: string, site: string) => (await payload.count({ collection: collection as never, where: { tenant: { equals: site } } })).totalDocs

beforeAll(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger', ip: '127.0.0.1', args: ['--nounixsocket'] } })
  const gated = (slug: string, hooked: boolean) => ({
    slug,
    access: hooked ? { read: () => true, create: () => true, update: () => true } : { read: () => true, create: write, update: write, delete: write },
    hooks: hooked ? { beforeChange: [onSite] } : {},
    versions: { drafts: true },
    fields: [{ name: 'title', type: 'text' as const }],
  })
  payload = await getPayload({
    key: 'roles-multi-tenant',
    config: await buildConfig({
      secret: 'test-secret-not-for-production',
      telemetry: false,
      typescript: { autoGenerate: false },
      db: mongooseAdapter({ url: mongo.getUri('roles'), ensureIndexes: true }),
      admin: { user: 'users' },
      collections: [
        { slug: 'tenants', fields: [{ name: 'name', type: 'text' }] },
        { slug: 'users', auth: true, fields: [{ name: 'platformRoles', type: 'select', hasMany: true, options: ['maintainer'] }] },
        gated('posts', false),
        gated('pages', true),
        { slug: 'notes', hooks: { beforeChange: [onSite] }, fields: [{ name: 'title', type: 'text' }, { name: 'tenant', type: 'relationship', relationTo: 'tenants' }] },
      ],
      plugins: [
        multiTenantPlugin({
          collections: { posts: {}, pages: {} },
          tenantsArrayField: { rowFields: [{ name: 'roles', type: 'select', hasMany: true, options: roles.options() }] },
          userHasAccessToAllTenants: (user) => roles.isPlatform(user, 'maintainer'),
        }) as Plugin,
      ],
    }),
  })
  const models = (payload.db as unknown as { collections: Record<string, { createCollection: () => Promise<unknown>; ensureIndexes: () => Promise<unknown> }> }).collections
  for (const m of Object.values(models)) await m.createCollection().catch(() => undefined)
  for (const m of Object.values(models)) await m.ensureIndexes()
  a = String((await payload.create({ collection: 'tenants' as never, data: { name: 'Site A' } as never })).id)
  b = String((await payload.create({ collection: 'tenants' as never, data: { name: 'Site B' } as never })).id)
  const user = (email: string, data: Doc) => payload.create({ collection: 'users', data: { email, password: 'a-made-up-test-password', ...data } as never }) as Promise<Doc>
  author = await user('author@example.com', { tenants: [{ tenant: a, roles: ['author'] }, { tenant: b, roles: ['member'] }] })
  maintainer = await user('maintainer@example.com', { platformRoles: ['maintainer'] })
}, 180_000)

afterAll(async () => {
  await payload?.destroy()
  await mongo?.stop()
})

describe('access.atLeast alone', () => {
  it('refuses creating on a site where the user is below the role', async () => {
    await expect(create('posts', { title: 'x', tenant: b }, author)).rejects.toThrow()
    expect(await count('posts', b)).toBe(0)
  })

  it('refuses moving a row to such a site', async () => {
    const post = await create('posts', { title: 'mine', tenant: a }, author)
    await expect(payload.update({ collection: 'posts' as never, id: post.id, data: { tenant: b } as never, ...as(author) })).rejects.toThrow()
    expect(await count('posts', b)).toBe(0)
  })

  it('still allows the user’s own site, and platform role holders anywhere', async () => {
    await expect(create('posts', { title: 'ok', tenant: a }, author)).resolves.toBeTruthy()
    await expect(create('posts', { title: 'ok', tenant: b }, maintainer)).resolves.toBeTruthy()
  })
})

describe('hooks.atLeast, with access left open so only the hook can refuse', () => {
  it('holds create, move, bulk update and duplicate to the saved site', async () => {
    await expect(create('pages', { title: 'x', tenant: b }, author)).rejects.toThrow()
    const page = await create('pages', { title: 'mine', tenant: a }, author)
    await expect(payload.update({ collection: 'pages' as never, id: page.id, data: { tenant: b } as never, ...as(author) })).rejects.toThrow()
    const bulk = await payload.update({ collection: 'pages' as never, where: { id: { equals: page.id } }, data: { tenant: b } as never, ...as(author) })
    expect([bulk.docs.length, bulk.errors.length]).toEqual([0, 1])
    await expect(payload.duplicate({ collection: 'pages' as never, id: page.id, data: { tenant: b } as never, ...as(author) })).rejects.toThrow()
    await expect(payload.duplicate({ collection: 'pages' as never, id: page.id, ...as(author) })).resolves.toBeTruthy()
    expect(await count('pages', b)).toBe(0)
  })

  it('holds edits, duplicates and restores of a row already on the other site', async () => {
    const theirs = (await payload.create({ collection: 'pages' as never, data: { title: 'theirs', tenant: b } as never })) as Doc
    await expect(payload.update({ collection: 'pages' as never, id: theirs.id, data: { title: 'edited' } as never, ...as(author) })).rejects.toThrow()
    await expect(payload.duplicate({ collection: 'pages' as never, id: theirs.id, ...as(author) })).rejects.toThrow()
    const version = (await payload.findVersions({ collection: 'pages' as never, where: { parent: { equals: theirs.id } } })).docs[0] as Doc
    await expect(payload.restoreVersion({ collection: 'pages' as never, id: version.id, ...as(author) })).rejects.toThrow()
    expect(await count('pages', b)).toBe(1)
  })

  it('refuses pulling another site’s row into the user’s own, overrideAccess or not', async () => {
    const theirs = (await payload.create({ collection: 'pages' as never, data: { title: 'pull', tenant: b } as never })) as Doc
    const move = { collection: 'pages' as never, id: theirs.id, data: { tenant: a } as never }
    await expect(payload.update({ ...move, ...as(author) })).rejects.toThrow()
    await expect(payload.update({ ...move, user: { ...author, collection: 'users' } as never })).rejects.toThrow()
    await payload.delete({ collection: 'pages' as never, id: theirs.id })
  })

  it('refuses a row with no site, and leaves server code with no user alone', async () => {
    await expect(create('pages', { title: 'nowhere' }, author)).rejects.toThrow()
    await expect(payload.create({ collection: 'pages' as never, data: { title: 'seed', tenant: a } as never })).resolves.toBeTruthy()
    expect(() => roles.hooks.atLeast('nope')).toThrow(/unknown role/)
  })
})

describe('access.atLeast with a list of sites', () => {
  it('needs the role on every site named', () => {
    const edit = (tenant: string[]) => write({ req: { user: author }, data: { title: 'x', tenant } } as never)
    expect(edit([a])).toEqual({ tenant: { in: [a] } })
    for (const list of [[a, b], [b], []]) expect(edit(list)).toBe(false)
  })

  it('refuses claiming a row with no site', async () => {
    const stray = (await payload.create({ collection: 'notes' as never, data: { title: 'stray' } as never })) as Doc
    await expect(payload.update({ collection: 'notes' as never, id: stray.id, data: { tenant: a } as never, user: { ...author, collection: 'users' } as never })).rejects.toThrow()
  })
})

describe('GraphQL', () => {
  /** The schema Payload's GraphQL route serves, run as a signed-in request. */
  async function gql(query: string) {
    const req = await createLocalReq({ user: { ...author, collection: 'users' } as never }, payload)
    req.payloadAPI = 'GraphQL'
    req.payloadDataLoader.clearAll()
    const res = await graphql({ schema: configToSchema(payload.config).schema, source: query, contextValue: { req, headers: {} } })
    return res as Doc
  }

  for (const [collection, Type] of [['posts', 'Post'], ['pages', 'Page']] as const) {
    it(`holds create, move and duplicate on ${collection} to the author’s own site`, async () => {
      const before = await count(collection, b)
      const made = await gql(`mutation { create${Type}(data: { title: "gql", tenant: "${a}" }) { id } }`)
      const id = made.data?.[`create${Type}`]?.id
      expect(id, JSON.stringify(made)).toBeTruthy()
      for (const query of [
        `mutation { create${Type}(data: { title: "x", tenant: "${b}" }) { id } }`,
        `mutation { update${Type}(id: "${id}", data: { tenant: "${b}" }) { id } }`,
        `mutation { duplicate${Type}(id: "${id}", data: { tenant: "${b}" }) { id } }`,
      ]) {
        const res = await gql(query)
        expect(res.errors?.[0]?.message, query).toMatch(/not allowed/i)
      }
      expect(await count(collection, b)).toBe(before)
    })
  }
})
