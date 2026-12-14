import { Kysely, sql } from 'kysely'

// Roles: what each grants, on types and on the CMS's other areas, and who has which. Admin is the CMS's own, which can
// do everything. Editor and Contributor are a start the site can change. Everyone here was an Admin until now, so they
// and the invites waiting stay that.
export async function up(db: Kysely<any>) {
  await db.schema
    .createTable('roles')
    .addColumn('id', 'text', (col) => col.primaryKey())
    .addColumn('name', 'text', (col) => col.notNull())
    .addColumn('description', 'text', (col) => col.notNull().defaultTo(''))
    // [{ type, actions }], type a type's id or * for every type, and actions create, read, update, delete and publish
    .addColumn('types', 'jsonb', (col) => col.notNull().defaultTo(sql`'[]'::jsonb`))
    .addColumn('areas', sql`text[]`, (col) => col.notNull().defaultTo(sql`'{}'::text[]`))
    .addColumn('created_by', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .addColumn('updated_by', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .execute()
  await sql`create unique index roles_name on roles (lower(name))`.execute(db)

  await db.schema
    .createTable('user_roles')
    .addColumn('user_id', 'uuid', (col) => col.notNull().references('users.id').onDelete('cascade'))
    .addColumn('role_id', 'text', (col) => col.notNull().references('roles.id').onDelete('cascade'))
    .addColumn('granted_by', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .addColumn('granted_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('user_roles_pkey', ['user_id', 'role_id'])
    .execute()
  await db.schema.createIndex('user_roles_role').on('user_roles').column('role_id').execute()

  // The roles an invite gives, which accepting it does once they still exist
  await db.schema
    .alterTable('invites')
    .addColumn('role_ids', sql`text[]`, (col) => col.notNull().defaultTo(sql`'{}'::text[]`))
    .execute()

  const entries = (...actions: Array<string>) => JSON.stringify([{ type: '*', actions }])
  await db
    .insertInto('roles')
    .values([
      { id: 'rol_admin', name: 'Admin', description: 'Can do everything, including what the CMS adds later.' },
      {
        id: 'rol_editor',
        name: 'Editor',
        description: 'Writes, publishes and archives every type, and looks after files, forms and submissions.',
        types: entries('create', 'read', 'update', 'delete', 'publish'),
        areas: sql`${[
          'media.upload',
          'media.read',
          'media.update',
          'media.delete',
          'forms.create',
          'forms.read',
          'forms.update',
          'forms.open',
          'submissions.read',
          'submissions.update',
          'submissions.archive',
          'chats',
        ]}::text[]`,
      },
      {
        id: 'rol_contributor',
        name: 'Contributor',
        description: 'Writes drafts of every type, for an editor to publish.',
        types: entries('create', 'read', 'update'),
        areas: sql`${['media.upload', 'media.read', 'forms.read', 'chats']}::text[]`,
      },
    ])
    .execute()
  await sql`
    insert into user_roles (user_id, role_id) select id, 'rol_admin' from users where removed_at is null
  `.execute(db)
  await sql`update invites set role_ids = '{rol_admin}'`.execute(db)
}

export async function down(db: Kysely<any>) {
  await db.schema.alterTable('invites').dropColumn('role_ids').execute()
  await db.schema.dropTable('user_roles').execute()
  await db.schema.dropTable('roles').execute()
}
