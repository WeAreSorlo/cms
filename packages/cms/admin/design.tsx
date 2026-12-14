import { versionSchema } from '../src/schemas'
import { ContentType, Entry, GroupsContext, SharedGroup, Status, TypesContext } from './api'
import { AssistantChat, Attachment } from './assistant'
import { Grid, columnsOf, useRows } from './bulk'
import { Assistant, AssistantContext, Chat, ChatFile, ChatMessage, Proposal } from './chat'
import { compare, compareParent } from './compare'
import { contrast, pairs } from './contrast'
import './design.scss'
import { TickedLine, Version, Versions } from './entries'
import { iconInput, useInputs } from './fields'
import { TypeGroups } from './groups'
import { entryFields, fieldChoicesOf, filterOf, whereOf } from './lists'
import { Media, MediaCard } from './media'
import {
  Check,
  CheckList,
  Migration,
  MigrationActions,
  MigrationsNotice,
  RanList,
  Run,
  RunOutcome,
  WaitingList,
  deletionsOf,
  deletionsQuestion,
} from './migrations'
import { AccountButton, AccountMenu } from './shell'
import {
  Badge,
  EmptyState,
  IconButton,
  ListFilters,
  Loading,
  Notice,
  PageHeader,
  Pages,
  Panel,
  PanelSlot,
  StatusBadge,
  useConfirm,
  useListQuery,
  useToast,
} from './ui'
import { AccountPanel, AccountTabs, Invite, InvitesTable, PeopleTable, Person, PersonPanel } from './users'
import { ChangeList, JsonChanges } from './versions'
import Form, { FieldSchema, FormHandle, Input, inputs } from '@sorlo/forms'
import { Archive, ArchiveRestore, ArrowDown, ArrowUp, Inbox, Plus, Sheet, Trash2 } from 'lucide-react'
import { ReactNode, useEffect, useMemo, useReducer, useRef, useState } from 'react'

const colours = [
  '--cms-page',
  '--cms-surface',
  '--cms-subtle',
  '--cms-rule',
  '--cms-border',
  '--cms-text',
  '--cms-muted',
  '--cms-accent',
  '--cms-accent-hover',
  '--cms-on-accent',
  '--cms-accent-tint',
  '--cms-accent-strong',
  '--cms-danger',
  '--cms-on-danger',
  '--cms-success',
  '--cms-warning',
]
const steps = ['xs', 'sm', 'base', 'lg', 'xl']
const sizes = ['--sorlo-size-1', '--sorlo-size-2', '--sorlo-size-3', '--sorlo-size-4', '--cms-size-6', '--cms-size-8']
const radii = ['--sorlo-size-1', '--sorlo-size-2', '--cms-radius-pill']
const shadows = ['--cms-shadow-1', '--cms-shadow-2']
// A dark shape on a transparent ground, so the squares behind it show, then the same chosen, then a file that isn't
// a picture
const shape = `data:image/svg+xml,${encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'><circle cx='5' cy='5' r='3'/></svg>")}`
const sample = {
  size: 2048,
  width: 10,
  height: 10,
  caption: null,
  createdAt: '2026-10-28T12:00:00Z',
  updatedAt: '2026-10-28T12:00:00Z',
}
const sampleFiles: Array<Media> = [
  { ...sample, id: 'shape', name: 'a-transparent-shape.svg', mime: 'image/svg+xml', alt: null, url: shape },
  { ...sample, id: 'chosen', name: 'chosen-in-a-picker.svg', mime: 'image/svg+xml', alt: 'A circle', url: shape },
  {
    ...sample,
    id: 'pdf',
    name: 'a-long-document-name-that-wraps-onto-two-lines.pdf',
    mime: 'application/pdf',
    width: null,
    height: null,
    alt: 'Terms',
    url: '',
  },
]

// People: you, someone Levi invited, someone who has never signed in, and someone removed, whom an invite brings back
const samplePerson = {
  lastActiveAt: null,
  invitedBy: null,
  removedAt: null,
  removedBy: null,
  roles: [{ id: 'rol_editor', name: 'Editor' }],
}
// A name too long for the nav's button, which the menu shows in full
const countess = { name: 'Augusta Ada King, Countess of Lovelace', email: 'ada@example.com' }

const samplePeople: Array<Person> = [
  {
    ...samplePerson,
    id: 'usr_ada',
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    createdAt: '2026-10-28T09:00:00Z',
    lastActiveAt: '2026-11-03T13:58:00Z',
  },
  {
    ...samplePerson,
    id: 'usr_alex',
    name: 'Alex Kim',
    email: 'alex@example.com',
    createdAt: '2026-11-01T10:00:00Z',
    lastActiveAt: '2026-11-02T16:20:00Z',
    invitedBy: { id: 'usr_ada', name: 'Ada Lovelace' },
  },
  { ...samplePerson, id: 'usr_bo', name: 'Bo Chen', email: 'bo@example.com', createdAt: '2026-11-02T11:00:00Z' },
]
const removedPerson: Person = {
  ...samplePerson,
  id: 'usr_sam',
  name: 'Sam Lee',
  email: 'sam@example.com',
  createdAt: '2026-10-29T09:00:00Z',
  removedAt: '2026-11-01T10:00:00Z',
  removedBy: { id: 'usr_ada', name: 'Ada Lovelace' },
}
const sampleInvites: Array<Invite> = [
  {
    id: 'inv_jo',
    email: 'jo@example.com',
    invitedBy: { id: 'usr_ada', name: 'Ada Lovelace' },
    createdAt: '2026-11-03T14:00:00Z',
    expiresAt: '2026-11-10T14:00:00Z',
    restores: null,
    roles: [{ id: 'rol_contributor', name: 'Contributor' }],
  },
  {
    id: 'inv_sam',
    email: 'sam@example.com',
    invitedBy: null,
    createdAt: '2026-10-20T09:00:00Z',
    expiresAt: '2026-10-27T09:00:00Z',
    restores: { id: 'usr_sam', name: 'Sam Lee', removedAt: '2026-11-01T10:00:00Z' },
    roles: [{ id: 'rol_editor', name: 'Editor' }],
  },
]

// Seven versions, newest first, a day apart, one of them saved by a user deleted since. Version 5, the live one in the
// changed entry's panels, is named and went live through an MCP token an hour after it was saved, and so did version
// 3, by someone since deleted. Version 7 was saved through an MCP token, and version 6 with the assistant.
const sampleVersions: Array<Version> = [7, 6, 5, 4, 3, 2, 1].map((number) => ({
  number,
  name: { 5: 'Launch copy', 3: 'Before the rebrand' }[number] ?? null,
  createdBy: number === 2 ? null : { id: 'usr_sample', name: 'Levi' },
  createdAt: `2026-10-${22 + number}T14:0${number}:00Z`,
  publishedAt: number === 5 || number === 3 ? `2026-10-${22 + number}T15:00:00Z` : null,
  publishedBy: number === 5 ? { id: 'usr_sample', name: 'Levi' } : null,
  via:
    number === 7
      ? { kind: 'token' as const, id: 'tok_sample', name: 'Claude Desktop' }
      : number === 6
        ? { kind: 'chat' as const, id: 'chat-1', name: 'Fix the typos in the launch post' }
        : null,
  publishedVia: number === 5 ? { kind: 'token' as const, id: 'tok_sample', name: 'Claude Desktop' } : null,
}))

// Two versions of a post for the comparison: a text and a box changed, a long text reworded, a field in a group, a
// link swapped for another, and a list with an item changed and one removed
const compareFields: Array<FieldSchema> = [
  { type: 'text', name: 'title', label: 'Title' },
  { type: 'textarea', name: 'intro', label: 'Intro' },
  { type: 'boolean', name: 'featured', label: 'Featured' },
  { type: 'group', name: 'seo', label: 'SEO', options: { fields: [{ type: 'text', name: 'title', label: 'Title' }] } },
  { type: 'relationship', name: 'author', label: 'Author', options: { maximum: 1 } },
  {
    type: 'repeater',
    name: 'links',
    label: 'Links',
    options: {
      fields: [
        { type: 'text', name: 'label', label: 'Label' },
        { type: 'url', name: 'url', label: 'URL' },
      ],
    },
  },
]
const sampleBefore = {
  title: 'Spring sale',
  intro: 'Our biggest sale of the year starts on Monday.',
  featured: false,
  seo: { title: 'Spring sale' },
  author: 'ada',
  links: [
    { label: 'Shop', url: 'https://example.com/shop' },
    { label: 'Terms', url: 'https://example.com/terms' },
  ],
}
const sampleAfter = {
  title: 'Spring sale',
  intro: 'Our biggest sale of the year starts on Friday, online and in stores.',
  featured: true,
  seo: { title: 'Spring sale: up to 50% off' },
  author: 'grace',
  links: [{ label: 'Shop now', url: 'https://example.com/shop' }],
}
// The page moved from Guide to Help too
const sampleChanges = [...compareParent('guide', 'help'), ...compare(compareFields, sampleBefore, sampleAfter)]
const sampleLinks = { ada: 'Ada Lovelace', grace: 'Grace Hopper', guide: 'Guide', help: 'Help' }

// The version page's panel for each kind of version: an old one, the current one, the live one, and an archived
// entry's, which can only be read
const versionPanels: Array<{
  label: string
  restore?: boolean
  remove?: boolean
  name?: string | null
  live?: boolean
}> = [
  { label: 'An old version', restore: true, remove: true, name: 'Before the rebrand' },
  { label: 'The current version', name: '' },
  { label: 'The live version', restore: true, name: 'Launch copy', live: true },
  { label: "An archived entry's version", name: null },
]

// One of the version page's panels, whose buttons toast what they'd do
function VersionPanel({ restore, remove, name, live }: Omit<(typeof versionPanels)[number], 'label'>) {
  const toast = useToast()
  return (
    <Panel
      label='About this version'
      actions={
        restore && (
          <button type='button' className='sorlo-button sorlo-button--primary' onClick={() => toast('Restoring')}>
            Restore
          </button>
        )
      }
      footer={
        remove && (
          <button type='button' className='sorlo-button sorlo-button--danger' onClick={() => toast('Asks first')}>
            <Trash2 /> Delete version
          </button>
        )
      }
    >
      <section>
        <h2>Saved</h2>
        <p>Levi · 27 Oct, 14:05</p>
      </section>
      {live && (
        <section>
          <h2>Last published</h2>
          <p>Levi · 27 Oct, 15:00</p>
        </section>
      )}
      {name !== null && (
        <div className='cms-version-name'>
          <Form schema={versionSchema} values={{ name }} />
          <button type='button' className='sorlo-button' onClick={() => toast('Named the version')}>
            Save name
          </button>
        </div>
      )}
    </Panel>
  )
}

// The entry editor's panel for each kind of entry: new, before and after a publish that can't go ahead, changed since
// its live version with the history shut and open, archived, and of a type without drafts, whose Save publishes
const panels: Array<{
  label: string
  status: 'new' | 'changed' | 'archived' | 'published'
  problem?: string
  open?: boolean
  drafts?: boolean
}> = [
  { label: 'A new entry', status: 'new' },
  {
    label: "A publish that can't go ahead",
    status: 'new',
    problem: '2 fields need fixing before this can be published.',
  },
  { label: 'Changed, with its history shut', status: 'changed' },
  { label: 'Changed, with its history open', status: 'changed', open: true },
  { label: 'Archived', status: 'archived' },
  { label: 'A type without drafts', status: 'published', drafts: false },
]

// One of the entry editor's panels, whose buttons toast what they'd do
function EntryPanel({ status, problem, open, drafts = true }: Omit<(typeof panels)[number], 'label'>) {
  const toast = useToast()
  const archived = status === 'archived'
  const entry = status !== 'new' && {
    ...sampleEntry('sample', archived ? 'draft' : status, {}),
    archivedAt: archived ? '2026-10-30T09:00:00Z' : null,
    publishedVersion: { changed: 5, published: 7, archived: null }[status],
  }
  const button = (label: string, tone?: 'primary' | 'danger', icon?: ReactNode) => (
    <button
      type='button'
      className={tone ? `sorlo-button sorlo-button--${tone}` : 'sorlo-button'}
      onClick={() => toast(label)}
    >
      {icon} {label}
    </button>
  )

  return (
    <Panel
      label='About this entry'
      problem={problem}
      actions={
        archived ? (
          button('Restore', 'primary', <ArchiveRestore />)
        ) : (
          <>
            {drafts && button('Save draft')}
            {button(drafts ? 'Publish' : 'Save', 'primary')}
          </>
        )
      }
      footer={
        entry &&
        (archived ? (
          button('Delete for good', 'danger', <Trash2 />)
        ) : (
          <>
            {drafts && entry.status !== 'draft' && button('Unpublish')}
            {button('Archive', undefined, <Archive />)}
          </>
        ))
      }
    >
      {entry && (
        <Versions
          versions={sampleVersions}
          entry={entry}
          drafts={drafts}
          defaultOpen={open}
          onRestore={(version) => toast(`Version ${version.number} is in the form`)}
        />
      )}
    </Panel>
  )
}

const buttons = [
  ['Secondary', 'sorlo-button'],
  ['Primary', 'sorlo-button sorlo-button--primary'],
  ['Danger', 'sorlo-button sorlo-button--danger'],
]

const choices = [
  { value: 'one', label: 'One' },
  { value: 'two', label: 'Two' },
  { value: 'three', label: 'Three' },
]
const children: Array<FieldSchema> = [
  { type: 'text', name: 'title', label: 'Title', width: 50 },
  { type: 'number', name: 'count', label: 'Count', width: 50 },
]

// What each input needs before it shows anything
const options: Record<string, Record<string, any>> = {
  checkbox: { choices },
  radio: { choices },
  select: { choices },
  content: { content: 'Content shows read-only text between fields.' },
  hidden: { value: 'hidden' },
  identifier: { source: 'text' },
  range: { min: 0, max: 10 },
  group: { fields: children },
  repeater: { fields: children },
  matrix: { fields: children },
  flexible: { layouts: [{ name: 'pair', label: 'Pair', fields: children }] },
}

// Every one of core's inputs, labelled with its own name and description
const everyInput = (state: string): Array<FieldSchema> =>
  Object.entries(inputs as Record<string, Partial<Input>>).map(([type, input]) => ({
    type,
    name: type,
    label: input.name?.(),
    instructions: input.description?.(),
    required: type !== 'content' && type !== 'hidden',
    readonly: state === 'readonly',
    disabled: state === 'disabled',
    options: options[type],
  }))

// Core's lists with items in them: a repeater each way, a matrix, a flexible field with two layouts, and a schema
// builder whose fields take half the width or show conditionally
const listSamples: Array<FieldSchema> = [
  { type: 'repeater', name: 'links', label: 'Repeater', options: { fields: children } },
  { type: 'repeater', name: 'stats', label: 'Horizontal repeater', options: { direction: 'x', fields: children } },
  { type: 'matrix', name: 'grid', label: 'Matrix', options: { fields: children, minimumColumns: 1 } },
  {
    type: 'flexible',
    name: 'blocks',
    label: 'Flexible content',
    options: {
      layouts: [
        { name: 'pair', label: 'Pair', fields: children },
        { name: 'note', label: 'Note', fields: [{ type: 'textarea', name: 'text', label: 'Text' }] },
      ],
    },
  },
  { type: 'schemabuilder', name: 'fields', label: 'Schema builder' },
]
const listValues = {
  links: [{ title: 'Shop now', count: 3 }, { title: 'Terms' }],
  stats: [
    { title: 'Visitors', count: 1200 },
    { title: 'Sign-ups', count: 87 },
    { title: 'Orders', count: 12 },
  ],
  grid: [
    [{ title: 'A1' }, { title: 'B1' }],
    [{ title: 'A2' }, { title: 'B2' }],
  ],
  blocks: [
    { _layout: 'pair', title: 'Spring sale', count: 2 },
    { _layout: 'note', text: 'Ends on Friday.' },
  ],
  fields: [
    { id: 'fld_title', type: 'text', name: 'title', label: 'Title', required: true, width: 50 },
    { id: 'fld_slug', type: 'identifier', name: 'slug', label: 'Slug', width: 50, options: { source: 'title' } },
    {
      id: 'fld_note',
      type: 'textarea',
      name: 'note',
      label: 'Note',
      conditions: [{ rules: [{ field: 'title', operator: 'notEquals', value: '' }] }],
    },
  ],
}

const stateSchema: Array<FieldSchema> = [
  {
    type: 'radio',
    name: 'state',
    label: 'Show the inputs',
    defaultValue: 'editable',
    options: {
      choices: [
        { value: 'editable', label: 'Editable' },
        { value: 'readonly', label: 'Read-only' },
        { value: 'disabled', label: 'Disabled' },
      ],
    },
  },
]

// The CMS's pickers: entries up to a maximum, so Choose goes once it's full, any number of files, and an icon
const pickerFields = (state: string): Array<FieldSchema> =>
  [
    { type: 'relationship', name: 'entries', label: 'Entries', instructions: 'Up to two.', options: { maximum: 2 } },
    { type: 'media', name: 'files', label: 'Files', instructions: 'Any number.' },
    { type: 'icon', name: 'icon', label: 'Icon', defaultValue: 'newspaper' },
  ].map((field) => ({ ...field, readonly: state === 'readonly', disabled: state === 'disabled' }))

// A type for the bulk editing grid: a required field, a number from 0, a box whose condition shows another field, a
// field in a group with a maximum length, and a list, which opens in a dialog
const gridType: ContentType = {
  id: 'typ_sample',
  name: 'sample',
  label: 'Sample products',
  structure: 'collection',
  titleField: 'name',
  fields: [
    { id: 'fld_name', type: 'text', name: 'name', label: 'Name', required: true },
    { id: 'fld_price', type: 'number', name: 'price', label: 'Price', options: { min: 0 } },
    { id: 'fld_sale', type: 'boolean', name: 'sale', label: 'On sale' },
    {
      id: 'fld_sale_price',
      type: 'number',
      name: 'sale_price',
      label: 'Sale price',
      conditions: [{ field: 'sale', operator: 'equals', value: true }],
    },
    {
      id: 'fld_seo',
      type: 'group',
      name: 'seo',
      label: 'SEO',
      options: {
        fields: [{ id: 'fld_seo_title', type: 'text', name: 'title', label: 'Title', options: { maxLength: 30 } }],
      },
    },
    {
      id: 'fld_specs',
      type: 'repeater',
      name: 'specs',
      label: 'Specs',
      options: { fields: [{ id: 'fld_spec', type: 'text', name: 'label', label: 'Label', required: true }] },
    },
  ],
}
const gridColumns = columnsOf(gridType.fields)

// The same products' list panel, which keeps its search and filter here rather than in the URL. The filtered one has
// a rule lists can use, and one they can't.
const listFields = entryFields(gridType.fields)
const listChoices = fieldChoicesOf(listFields)
const listSearch: Array<FieldSchema> = [
  { name: 'search', label: 'Search', type: 'text', options: { placeholder: 'Name' } },
]
const listPanels = [
  { label: 'A list with an entry ticked', start: '' },
  {
    label: 'Searched and filtered',
    start: new URLSearchParams({
      search: 'lamp',
      filter: JSON.stringify([
        {
          rules: [
            { field: 'values.price', operator: 'greaterThan', value: '30' },
            { field: 'values.name', operator: 'startsWith', value: 'Desk' },
          ],
        },
      ]),
    }).toString(),
  },
]

function ListPanel({ start }: { start: string }) {
  const toast = useToast()
  const list = useListQuery(undefined, start)
  const { left } = whereOf(listFields, filterOf(list.params))
  return (
    <Panel
      label='Products'
      sheet='Filters'
      actions={
        <>
          <button type='button' className='sorlo-button sorlo-button--primary' onClick={() => toast('Opens New')}>
            <Plus /> New product
          </button>
          {!list.filtered && (
            <button type='button' className='sorlo-button' onClick={() => toast('Opens the grid')}>
              <Sheet /> Bulk edit 1 entry
            </button>
          )}
        </>
      }
      footer={
        <>
          {!list.filtered && (
            <button
              type='button'
              className='sorlo-button sorlo-button--danger'
              onClick={() => toast('Asks before archiving')}
            >
              <Archive /> Archive 1 entry
            </button>
          )}
          <button type='button' className='sorlo-button' onClick={() => toast('Opens the archive')}>
            Open the archive
          </button>
        </>
      }
    >
      <ListFilters
        list={list}
        schema={listSearch}
        fieldChoices={listChoices}
        count={list.filtered ? 1 : gridEntries.length}
        noun={['entry', 'entries']}
        left={left}
      />
    </Panel>
  )
}

// The line above a list's table in each of its states, for a list of 1,240 entries 15 to a page
const tickedLines: Array<{ label: string } & Omit<Parameters<typeof TickedLine>[0], 'onSelectAll' | 'onUntickAll'>> = [
  { label: 'The whole page ticked', ticked: 15, onPage: 15, shown: 15, total: 1240, every: false },
  {
    label: 'The whole page ticked, with a filter',
    ticked: 15,
    onPage: 15,
    shown: 15,
    total: 37,
    every: false,
    matching: 'matching your filter',
  },
  { label: 'Selecting', ticked: 15, onPage: 15, shown: 15, total: 1240, every: false, selecting: true },
  { label: 'More than 10,000', ticked: 15, onPage: 15, shown: 15, total: 12_480, every: false },
  { label: 'Every entry ticked', ticked: 1240, onPage: 15, shown: 15, total: 1240, every: true },
  { label: 'Some ticked on other pages', ticked: 1239, onPage: 14, shown: 15, total: 1240, every: false },
  {
    label: "Select all couldn't",
    ticked: 15,
    onPage: 15,
    shown: 15,
    total: 1240,
    every: false,
    problem: 'Bad Gateway',
  },
]

const sampleEntry = (id: string, status: Status, values: Record<string, any>): Entry => ({
  id,
  type: 'sample',
  slug: null,
  uri: null,
  parentId: null,
  position: null,
  values,
  createdAt: '2026-10-29T12:00:00Z',
  updatedAt: '2026-10-29T12:00:00Z',
  publishedAt: status === 'draft' ? null : '2026-10-29T12:00:00Z',
  archivedAt: null,
  createdBy: null,
  updatedBy: null,
  status,
  version: 1,
  publishedVersion: status === 'draft' ? null : 1,
})

// One of each: as saved, with values its checks refuse, and an unfinished draft, which Save takes but Publish doesn't
const gridEntries = [
  sampleEntry('lamp', 'published', {
    name: 'Desk lamp',
    price: 40,
    sale: true,
    sale_price: 32,
    seo: { title: 'A brass desk lamp' },
    specs: [{ label: 'Brass' }, { label: 'LED' }],
  }),
  sampleEntry('chair', 'changed', {
    name: 'Armchair',
    price: -5,
    sale: false,
    seo: { title: 'An armchair, far too long for a title' },
  }),
  sampleEntry('shelf', 'draft', { name: '', price: 120, sale: false }),
]

// A type's own groups, one inside a layout, and a use of a shared group, as the type editor lists them. Each state's
// copy has ids of its own, since buttons are named through them.
const sampleGroups = new Map<string, SharedGroup>([
  ['seo', { id: 'grp_sample', name: 'seo', label: 'SEO', fields: [] }],
])
const groupFields = (state: string): Array<FieldSchema> => [
  { id: `fld_address_${state}`, type: 'group', name: 'address', label: 'Address', options: { fields: [] } },
  {
    id: `fld_blocks_${state}`,
    type: 'flexible',
    name: 'blocks',
    label: 'Blocks',
    options: {
      layouts: [
        {
          id: `lay_cta_${state}`,
          name: 'cta',
          label: 'Call to action',
          fields: [
            { id: `fld_button_${state}`, type: 'group', name: 'button', label: 'Button', options: { fields: [] } },
          ],
        },
      ],
    },
  },
  {
    id: `fld_seo_${state}`,
    type: 'shared',
    name: 'seo',
    label: 'Search and sharing',
    options: { group: 'grp_sample' },
  },
]

// The assistant's chats and replies, with what Markdown can and can't do in a reply
const sampleChats: Array<Chat> = [
  {
    id: 'chat-1',
    title: 'Which posts mention the preview?',
    createdAt: '2026-11-02T09:00:00Z',
    updatedAt: '2026-11-02T09:05:00Z',
  },
  { id: 'chat-2', title: null, createdAt: '2026-11-01T16:00:00Z', updatedAt: '2026-11-01T16:00:00Z' },
]
const sampleReply =
  'Four posts mention it. Two call it a **private preview**, and two a *closed beta*:\n\n' +
  '- [Launch day](#/design) and [Pricing](#/design) say private preview\n' +
  '- [Roadmap](#/design) says closed beta, and so does `values.summary` in [FAQ](#/design)\n\n' +
  '| Post | Says |\n| --- | --- |\n| Launch day | private preview |\n| Roadmap | closed beta |\n\n' +
  'HTML such as <b>this</b> is dropped, an image ![like this](https://example.com/x.png) never loads, and a ' +
  '[script link](javascript:alert(1)) keeps only its text.'
const sampleMessages: Array<ChatMessage> = [
  { role: 'user', text: 'Which posts mention the private preview?' },
  {
    role: 'assistant',
    parts: [
      { type: 'step', text: 'Searched entries for “private preview”: 4 found', failed: false },
      { type: 'step', text: 'Read an entry: failed', failed: true },
      { type: 'step', text: 'Read “Launch day”', failed: false },
      { type: 'text', text: sampleReply },
    ],
    notice: null,
  },
  { role: 'user', text: 'Check this page for typos\nand say where each one is' },
  {
    role: 'assistant',
    parts: [{ type: 'text', text: 'The intro has two:' }],
    notice: { tone: 'warning', text: 'The reply reached its length limit, so it was cut off.' },
  },
]
// Changes the assistant proposed: one waiting on an entry with other changes that aren't live, a find and replace with
// one applied and published, one stale and one waiting, a new form with the event that shows it, which applying makes
// first, new alt text for two files, one applied, a new content type with its first entry, a change to a type that
// renames, adds, requires and removes fields, and one applied
const proposalTypes = new Map<string, ContentType>([
  [
    'post',
    {
      id: 'typ_post',
      name: 'post',
      label: 'Posts',
      singular: 'Post',
      structure: 'collection',
      titleField: 'title',
      fields: [
        { type: 'text', name: 'title', label: 'Title' },
        { type: 'textarea', name: 'intro', label: 'Intro' },
      ],
    },
  ],
  [
    'event',
    {
      id: 'typ_event',
      name: 'event',
      label: 'Events',
      singular: 'Event',
      structure: 'collection',
      titleField: 'title',
      fields: [
        { type: 'text', name: 'title', label: 'Title' },
        { type: 'datetime', name: 'starts_at', label: 'Starts' },
        { type: 'form', name: 'form', label: 'Form' },
      ],
    },
  ],
])
// A new type for job openings, whose first opening is proposed with it
const jobsType: ContentType = {
  id: 'typ_jobs',
  name: 'jobs',
  label: 'Jobs',
  singular: 'Job',
  structure: 'collection',
  titleField: 'title',
  slugField: 'slug',
  fields: [
    { id: 'fld_job_title', type: 'text', name: 'title', label: 'Title', required: true },
    {
      id: 'fld_job_slug',
      type: 'identifier',
      name: 'slug',
      label: 'Slug',
      required: true,
      options: { source: 'title', format: 'kebab' },
    },
    {
      id: 'fld_job_location',
      type: 'select',
      name: 'location',
      label: 'Location',
      options: {
        choices: [
          { value: 'remote', label: 'Remote' },
          { value: 'london', label: 'London' },
        ],
      },
    },
    {
      id: 'fld_job_details',
      type: 'group',
      name: 'details',
      label: 'Details',
      options: {
        fields: [
          { id: 'fld_job_salary', type: 'text', name: 'salary', label: 'Salary' },
          { id: 'fld_job_closes', type: 'date', name: 'closes_on', label: 'Closes on' },
        ],
      },
    },
    { id: 'fld_job_seo', type: 'shared', name: 'seo', label: 'SEO', options: { group: 'grp_sample' } },
  ],
}
// Posts as their file has them, then with the intro renamed, a reading time added, the subtitle gone and the title
// required
const postFile: ContentType = {
  id: 'typ_post',
  name: 'post',
  label: 'Posts',
  singular: 'Post',
  structure: 'collection',
  titleField: 'title',
  fields: [
    { id: 'fld_post_title', type: 'text', name: 'title', label: 'Title' },
    { id: 'fld_post_subtitle', type: 'text', name: 'subtitle', label: 'Subtitle' },
    { id: 'fld_post_intro', type: 'textarea', name: 'intro', label: 'Intro' },
  ],
}
const postChanged: ContentType = {
  ...postFile,
  fields: [
    { id: 'fld_post_title', type: 'text', name: 'title', label: 'Title', required: true },
    { id: 'fld_post_intro', type: 'textarea', name: 'summary', label: 'Summary' },
    { id: 'fld_post_reading', type: 'number', name: 'reading_time', label: 'Reading time', options: { min: 1 } },
  ],
}
const proposalOf = (proposal: Partial<Proposal>): Proposal => ({
  id: 'prp_sample',
  kind: 'entry',
  targetId: 'design',
  isNew: false,
  type: 'post',
  before: null,
  after: { values: {} },
  status: 'pending',
  version: null,
  published: false,
  needs: [],
  title: 'Launch day',
  ...proposal,
})
const previewed = (title: string, intro: string) => ({
  before: { values: { intro } },
  after: { values: { intro: intro.replace('private preview', 'public beta') } },
  title,
})
const proposalMessages: Array<ChatMessage> = [
  { role: 'user', text: 'Fix the typos in the launch post' },
  {
    role: 'assistant',
    parts: [
      { type: 'step', text: 'Read “Lanch day”', failed: false },
      {
        type: 'step',
        text: 'Proposed changes to “Launch day”',
        failed: false,
        proposals: [
          proposalOf({
            id: 'typos',
            before: { values: { title: 'Lanch day', intro: 'Teh preview opens today, for everyone on the list.' } },
            after: { values: { title: 'Launch day', intro: 'The preview opens today, for everyone on the list.' } },
            title: 'Lanch day',
            entryStatus: 'changed',
          }),
        ],
      },
      { type: 'text', text: 'Two typos, in the title and the intro.' },
    ],
    notice: null,
  },
  { role: 'user', text: "Update all references to 'private preview' to 'public beta'" },
  {
    role: 'assistant',
    parts: [
      {
        type: 'step',
        text: 'Proposed replacing “private preview” with “public beta” in 3 entries',
        failed: false,
        proposals: [
          proposalOf({
            id: 'one',
            status: 'applied',
            version: 4,
            published: true,
            ...previewed('Launch day', 'Join the private preview.'),
          }),
          proposalOf({ id: 'two', status: 'stale', ...previewed('Pricing', 'The private preview is free.') }),
          proposalOf({ id: 'three', ...previewed('Roadmap', 'Then the private preview, then launch.') }),
        ],
      },
      { type: 'text', text: 'Three posts mention it. Pricing changed after I proposed it, so ask me again for it.' },
    ],
    notice: null,
  },
  { role: 'user', text: 'Create a new event page with a form for our Kubecon stall' },
  {
    role: 'assistant',
    parts: [
      {
        type: 'step',
        text: 'Proposed a new form, “Kubecon sign-ups”',
        failed: false,
        proposals: [
          proposalOf({
            id: 'form',
            kind: 'form',
            isNew: true,
            type: null,
            after: {
              label: 'Kubecon sign-ups',
              name: 'kubecon_sign_ups',
              fields: [
                { name: 'name', type: 'text', label: 'Name', required: true },
                { name: 'email', type: 'email', label: 'Email', required: true },
                { name: 'company', type: 'text', label: 'Company' },
              ],
            },
            title: 'Kubecon sign-ups',
          }),
        ],
      },
      {
        type: 'step',
        text: 'Proposed a new event, “Kubecon stall”',
        failed: false,
        proposals: [
          proposalOf({
            id: 'event',
            isNew: true,
            type: 'event',
            after: { values: { title: 'Kubecon stall', starts_at: '2026-11-10T09:00', form: 'form' }, parentId: null },
            needs: ['form'],
            title: 'Kubecon stall',
          }),
        ],
      },
      { type: 'text', text: 'Apply the event, and its form is made first, closed until you open it.' },
    ],
    notice: null,
  },
  { role: 'user', text: 'Add meaningful alt text to these logos' },
  {
    role: 'assistant',
    parts: [
      { type: 'step', text: 'Viewed 2 files', failed: false },
      {
        type: 'step',
        text: 'Proposed new details for 2 files',
        failed: false,
        proposals: [
          proposalOf({
            id: 'logo',
            kind: 'media',
            type: null,
            before: { alt: null },
            after: { alt: 'A black circle on a clear background' },
            title: 'a-transparent-shape.svg',
            image: shape,
            status: 'applied',
            published: true,
          }),
          proposalOf({
            id: 'mark',
            kind: 'media',
            type: null,
            before: { alt: 'Circle' },
            after: { alt: 'Our mark, a black circle' },
            title: 'chosen-in-a-picker.svg',
            image: shape,
          }),
        ],
      },
      { type: 'text', text: 'Both are simple marks, so the alt text says what they show.' },
    ],
    notice: null,
  },
  { role: 'user', text: 'Make a jobs type with a title, a location, a salary and a closing date, and add a designer' },
  {
    role: 'assistant',
    parts: [
      { type: 'step', text: 'Read the field types', failed: false },
      {
        type: 'step',
        text: 'Proposed a new content type, “Jobs”',
        failed: false,
        proposals: [
          proposalOf({
            id: 'jobs',
            kind: 'type',
            targetId: 'typ_jobs',
            isNew: true,
            type: 'jobs',
            after: jobsType,
            title: 'Jobs',
            migration: null,
          }),
        ],
      },
      {
        type: 'step',
        text: 'Proposed a new job, “Designer”',
        failed: false,
        proposals: [
          proposalOf({
            id: 'designer',
            isNew: true,
            type: 'jobs',
            after: { values: { title: 'Designer', slug: 'designer', location: 'remote' }, parentId: null },
            needs: ['jobs'],
            title: 'Designer',
          }),
        ],
      },
      { type: 'text', text: 'Apply the opening, and the type is made first.' },
    ],
    notice: null,
  },
  { role: 'user', text: 'In posts, rename the intro to summary, add a reading time and drop the subtitle' },
  {
    role: 'assistant',
    parts: [
      {
        type: 'step',
        text: 'Proposed changes to the content type “Posts”',
        failed: false,
        proposals: [
          proposalOf({
            id: 'posts',
            kind: 'type',
            targetId: 'typ_post',
            type: 'post',
            before: postFile,
            after: postChanged,
            title: 'Posts',
            entries: 12,
            migration: {
              file: null,
              notes: [
                "Flagged: deletes the values of subtitle, which down can't bring back. Old versions keep them",
                'Flagged: title is now required, so some entries may not pass. Run sorlo migrate --check',
              ],
            },
          }),
        ],
      },
      {
        type: 'text',
        text: 'Renaming and removing fields changes what the API returns, so the site needs updating too.',
      },
    ],
    notice: null,
  },
  { role: 'user', text: 'Call the posts Articles' },
  {
    role: 'assistant',
    parts: [
      {
        type: 'step',
        text: 'Proposed changes to the content type “Posts”',
        failed: false,
        proposals: [
          proposalOf({
            id: 'articles',
            kind: 'type',
            targetId: 'typ_post',
            type: 'post',
            before: postFile,
            after: { ...postFile, label: 'Articles', singular: 'Article' },
            title: 'Articles',
            entries: 12,
            status: 'applied',
            migration: null,
          }),
        ],
      },
      { type: 'text', text: 'Only its labels change, so it needed no migration.' },
    ],
    notice: null,
  },
  { role: 'user', text: 'Call the intro the summary' },
  {
    role: 'assistant',
    parts: [
      {
        type: 'step',
        text: 'Proposed changes to the content type “Articles”',
        failed: false,
        proposals: [
          proposalOf({
            id: 'summary',
            kind: 'type',
            targetId: 'typ_post',
            type: 'post',
            before: postFile,
            after: {
              ...postFile,
              fields: postFile.fields.map((field) =>
                field.name === 'intro' ? { ...field, name: 'summary', label: 'Summary' } : field,
              ),
            },
            title: 'Articles',
            entries: 12,
            status: 'applied',
            migration: { file: '2026_11_02_181947_post.ts', notes: [] },
          }),
        ],
      },
      { type: 'text', text: "Its migration renames every post's intro once it runs." },
    ],
    notice: null,
  },
]

// A file attached to a message, as the chat's server gives it, with its dates
const attachedFile: ChatFile = {
  ...sampleFiles[0],
  createdAt: new Date(sample.createdAt),
  updatedAt: new Date(sample.createdAt),
  createdBy: null,
}

// A message being written, with a file going up, one the media library turned away, and one attached
const sampleDraft: Array<Attachment> = [
  { key: 1, name: 'beach.jpg' },
  {
    key: 2,
    name: 'notes.zip',
    problem: "ZIP files can't be uploaded. Allowed: image/*, video/*, audio/*, application/pdf.",
  },
  { key: 3, name: attachedFile.name, file: attachedFile },
]

const assistants: Array<{ label: string; assistant: Partial<Assistant>; draft?: Array<Attachment> }> = [
  { label: 'A chat', assistant: {} },
  {
    label: 'Attached files',
    assistant: {
      messages: [
        { role: 'user', text: 'Set this image as the cover photo for this post', files: [attachedFile, null] },
        {
          role: 'assistant',
          parts: [
            { type: 'step', text: 'Proposed changes to “Launch day”', failed: false },
            { type: 'text', text: 'Proposed the first image as its cover photo. The second has been deleted.' },
          ],
          notice: null,
        },
      ],
    },
    draft: sampleDraft,
  },
  { label: 'Proposed changes', assistant: { messages: proposalMessages } },
  {
    label: 'Replying',
    assistant: {
      replying: true,
      messages: [
        sampleMessages[0],
        {
          role: 'assistant',
          parts: [
            { type: 'step', text: 'Searched entries for “private preview”: 4 found', failed: false },
            { type: 'text', text: 'Four posts mention' },
          ],
          notice: null,
        },
      ],
    },
  },
  {
    label: 'Stopped, declined and failed',
    assistant: {
      messages: [
        { role: 'user', text: 'Write it all out' },
        { role: 'assistant', parts: [{ type: 'text', text: 'Here goes' }], notice: { tone: 'info', text: 'Stopped.' } },
        { role: 'user', text: 'Something odd' },
        {
          role: 'assistant',
          parts: [],
          notice: { tone: 'warning', text: 'The assistant declined to answer this. Try asking another way.' },
        },
        { role: 'user', text: 'Once more' },
        {
          role: 'assistant',
          parts: [],
          notice: {
            tone: 'danger',
            text: 'Anthropic is limiting how often this site can ask right now. Try again in a minute.',
          },
        },
      ],
    },
  },
  { label: 'A new chat', assistant: { chat: null, messages: [] } },
]

// A stand-in for the shell's assistant, which never sends anything
const sampleAssistant = (assistant: Partial<Assistant>, toast: (message: string) => void): Assistant => ({
  chats: sampleChats,
  more: true,
  showMore: async () => toast('Showed more chats'),
  chat: sampleChats[0],
  messages: sampleMessages,
  replying: false,
  status: '',
  open: async () => toast('Opened a chat'),
  hold: () => ({ chat: sampleChats[0], opened: 0 }),
  send: async () => void toast('Sent'),
  stop: () => toast('Stopped'),
  // Nothing uploads from here, so an attached file shows as the sample's
  upload: async (file) => ({ file: { ...attachedFile, name: file.name } }),
  discard: (file) => toast(`Deleted ${file.name}`),
  rename: async () => undefined,
  remove: async () => undefined,
  me: 'usr_sample',
  decided: {},
  problems: { three: "Not applied, since it doesn't pass its checks now:\nintro: Use at most 200 characters." },
  decide: async (action, ids) => {
    toast(`${action === 'apply' ? 'Applied' : 'Skipped'} ${ids.length === 1 ? 'the change' : `${ids.length} changes`}`)
    return 0
  },
  refresh: async () => undefined,
  ...assistant,
})

// The Migrations page's samples, whose steps name these types by label
const migrationTypes = new Map<string, ContentType>([
  ['blog', { id: 'typ_blog', name: 'blog', label: 'Blog posts', structure: 'collection', fields: [] }],
  ['pages', { id: 'typ_pages', name: 'pages', label: 'Pages', structure: 'hierarchical', fields: [] }],
])
const waitingMigration = (name: string, more: Partial<Migration> = {}): Migration => ({
  name,
  kind: 'content',
  status: 'waiting',
  batch: null,
  ranAt: null,
  steps: [],
  notes: [],
  problem: null,
  ...more,
})
const cmsWaiting: Migration = {
  name: '2026_11_03_000023_add_example',
  kind: 'cms',
  status: 'waiting',
  batch: null,
  ranAt: null,
}
const blogWaiting = waitingMigration('2026_11_02_181947_blog', {
  steps: [
    { helper: 'renameType', from: 'news', to: 'blog' },
    { helper: 'renameField', type: 'blog', from: 'title', to: 'headline' },
    { helper: 'renameField', type: 'blog', from: 'seo_title', to: 'seo.title' },
    { helper: 'removeField', type: 'blog', path: 'summary' },
    { helper: 'addField', type: 'blog', path: 'featured', value: false },
    { helper: 'mapField', type: 'blog', path: 'price' },
  ],
  notes: [
    {
      kind: 'flag',
      line: 7,
      text: "deletes the values of summary, which down can't bring back. Old versions keep them",
    },
    {
      kind: 'flag',
      line: 10,
      text: 'headline is now required, so some entries may not pass. Run sorlo migrate --check',
    },
    { kind: 'todo', line: 12, text: 'price changed from text to number. Convert its values here, and back in down' },
  ],
})
const pagesWaiting = waitingMigration('2026_11_02_182123_pages', {
  steps: [
    { helper: 'renameLayout', type: 'pages', from: 'blocks.quote', to: 'blocks.citation' },
    { helper: 'removeLayout', type: 'pages', path: 'blocks.gallery' },
    { helper: 'update', type: 'pages' },
  ],
})
const brokenWaiting = waitingMigration('2026_11_02_182500_pages', {
  problem: 'Transform failed with 1 error: Unexpected ")" at line 4',
})
const sampleWaiting = [cmsWaiting, blogWaiting, pagesWaiting, brokenWaiting]
const sampleRan: Array<Migration> = [
  ['2026_10_29_170107_blog', 'content', 4, '2026-10-29T17:02:00Z'],
  ['2026_10_30_091500_pages', 'content', 5, '2026-10-30T09:16:00Z'],
  ['2026_10_28_000000_create_users_table', 'cms', 1, '2026-10-28T09:00:00Z'],
  ['2026_10_28_000001_create_sessions_table', 'cms', 1, '2026-10-28T09:00:00Z'],
].map(([name, kind, batch, ranAt]) => ({ name, kind, status: 'ran', batch, ranAt }) as Migration)
const sampleRun = (run: Partial<Run>): Run => ({
  status: 'running',
  migrations: [cmsWaiting.name, blogWaiting.name, pagesWaiting.name],
  ran: [],
  step: null,
  failed: null,
  startedBy: { id: 'usr_levi', name: 'Levi' },
  startedAt: '2026-11-02T19:00:00Z',
  finishedAt: null,
  ...run,
})
const runs = {
  running: sampleRun({
    ran: [cmsWaiting.name],
    step: { kind: 'migration', name: blogWaiting.name, done: 1500, total: 12000 },
  }),
  linking: sampleRun({
    ran: [cmsWaiting.name, blogWaiting.name, pagesWaiting.name],
    step: { kind: 'links', name: null, done: 3000, total: 12000 },
  }),
  done: sampleRun({
    status: 'done',
    ran: [cmsWaiting.name, blogWaiting.name, pagesWaiting.name],
    finishedAt: '2026-11-02T19:01:00Z',
  }),
  failed: sampleRun({
    status: 'failed',
    ran: [cmsWaiting.name],
    failed: { name: blogWaiting.name, message: "Can't rename the type news to blog, which already has entries." },
    finishedAt: '2026-11-02T19:00:20Z',
  }),
}
const sampleCheck: Check = {
  entries: 2,
  failures: [
    {
      entry: { id: 'ent_launch', type: 'blog', title: 'Launch day', archived: false },
      copy: 'live',
      messages: { headline: ['This field is required.'] },
    },
    {
      entry: { id: 'ent_old', type: 'news', title: null, archived: true },
      copy: 'draft',
      messages: { type: ["There's no content type named news any more."] },
    },
  ],
}

const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()

// The design system's tokens and components in the current theme, for checking changes to them. sorlo dev serves it at
// #/design, and the built admin leaves it out.
export default function Design() {
  // Reads the tokens again whenever the theme changes, from the switch or from the OS
  const [, rerender] = useReducer((count: number) => count + 1, 0)
  useEffect(() => {
    const os = matchMedia('(prefers-color-scheme: dark)')
    const update = () => rerender()
    const observer = new MutationObserver(update)
    observer.observe(document.documentElement, { attributeFilter: ['data-theme'] })
    os.addEventListener('change', update)
    return () => {
      observer.disconnect()
      os.removeEventListener('change', update)
    }
  }, [])

  const [state, setState] = useState('editable')
  const schema = useMemo(() => everyInput(state), [state])
  const cmsInputs = useInputs()
  const pickerInputs = useMemo(() => ({ ...cmsInputs, icon: iconInput }), [cmsInputs])
  const pickerSchema = useMemo(() => pickerFields(state), [state])
  const form = useRef<FormHandle>(null)
  const toast = useToast()
  const confirm = useConfirm()
  const [page, setPage] = useState(2)
  const grid = useRows(gridType)
  useEffect(() => grid.setRows(gridEntries.map((entry) => grid.check({ entry, values: entry.values }))), [])

  // What a row looks like once the server refuses it
  const refuse = () =>
    grid.setRows((rows) =>
      rows?.map((row, index) =>
        index === 0
          ? grid.check({
              ...row,
              failed: { publish: false, messages: { name: ['Another product here already uses this name.'] } },
            })
          : row,
      ),
    )

  return (
    <div className='cms-design'>
      <PageHeader title='Design system' />
      <p>
        The admin's tokens and components in the current theme. Only <code>sorlo dev</code> shows this page.
      </p>

      <h2>Account menu</h2>
      <p>
        At the foot of the nav, the person's initials and name, cut short when it's too long, open their menu above it,
        or below it where there's no room: who they are, Your account, MCP tokens where MCP is on, the theme and
        density, which switch at once and are remembered in this browser, and Sign out. Your account has two tabs,
        Profile and MCP tokens.
      </p>
      <div className='cms-design__account'>
        <div className='cms-nav__user'>
          <AccountButton name={countess.name} />
        </div>
        <div className='cms-popover cms-account-menu'>
          <AccountMenu user={countess} mcp section='account' onSignOut={() => toast('Signed out')} />
        </div>
      </div>
      <AccountTabs current='profile' />

      <h2>Colour</h2>
      <ul className='cms-design__swatches'>
        {colours.map((name) => (
          <li key={name}>
            <span className='cms-design__swatch' style={{ background: `var(${name})` }} />
            <code>{name}</code>
            {token(name)}
          </li>
        ))}
      </ul>

      <h2>Contrast</h2>
      <table className='cms-table'>
        <thead>
          <tr>
            <th>Sample</th>
            <th>Pair</th>
            <th>Ratio</th>
            <th>Needs</th>
          </tr>
        </thead>
        <tbody>
          {pairs.map(([foreground, background, minimum]) => {
            const ratio = contrast(token(foreground), token(background))
            return (
              <tr key={`${foreground} ${background}`}>
                <td>
                  <span
                    className='cms-design__sample'
                    style={{ color: `var(${foreground})`, background: `var(${background})` }}
                  >
                    Aa
                  </span>
                </td>
                <td>
                  <code>{foreground}</code> on <code>{background}</code>
                </td>
                <td>{ratio.toFixed(2)}:1</td>
                <td className={ratio < minimum ? 'cms-design__fails' : undefined}>
                  {minimum}:1, {ratio < minimum ? 'fails' : 'passes'}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>

      <h2>Type</h2>
      {steps.map((step) => (
        <p key={step} style={{ fontSize: `var(--cms-text-${step})`, lineHeight: `var(--cms-leading-${step})` }}>
          <code>--cms-text-{step}</code>, {token(`--cms-text-${step}`)} on {token(`--cms-leading-${step}`)}: Archive the
          blog post, then restore it.
        </p>
      ))}

      <h2>Spacing</h2>
      <ul className='cms-design__scale'>
        {sizes.map((name) => (
          <li key={name}>
            <span className='cms-design__bar' style={{ width: `var(${name})` }} />
            <code>{name}</code>
            {token(name)}
          </li>
        ))}
      </ul>

      <h2>Radius and elevation</h2>
      <ul className='cms-design__boxes'>
        {radii.map((name) => (
          <li key={name} style={{ borderRadius: `var(${name})` }}>
            <code>{name}</code>
          </li>
        ))}
        {shadows.map((name) => (
          <li key={name} style={{ boxShadow: `var(${name})` }}>
            <code>{name}</code>
          </li>
        ))}
      </ul>

      <h2>Buttons</h2>
      <p>Hover over them or tab to them for their other states.</p>
      {[false, true].map((disabled) => (
        <div key={String(disabled)} className='actions'>
          {buttons.map(([label, className]) => (
            <button key={label} type='button' className={className} disabled={disabled}>
              {disabled ? `${label}, disabled` : label}
            </button>
          ))}
        </div>
      ))}
      <div className='actions'>
        <IconButton label='Move up' onClick={() => toast('Moved up')}>
          <ArrowUp />
        </IconButton>
        <IconButton label='Move down' disabled onClick={() => {}}>
          <ArrowDown />
        </IconButton>
        <button type='button' className='sorlo-button' onClick={() => toast('Saved')}>
          Show a toast
        </button>
        <button
          type='button'
          className='sorlo-button'
          onClick={async () => {
            const sure = await confirm({
              title: 'Delete the sample for good?',
              body: 'This only shows the dialog. Nothing is deleted.',
              action: 'Delete for good',
              danger: true,
            })
            toast(sure ? 'Went ahead' : 'Cancelled')
          }}
        >
          Ask to confirm
        </button>
      </div>

      <h2>Notices and badges</h2>
      {(['info', 'success', 'warning', 'danger'] as const).map((tone) => (
        <Notice key={tone} tone={tone}>
          The {tone} tone.
        </Notice>
      ))}
      <div className='actions'>
        {(['neutral', 'accent', 'success', 'warning', 'danger'] as const).map((tone) => (
          <Badge key={tone} tone={tone}>
            {tone}
          </Badge>
        ))}
      </div>

      <h2>Publishing</h2>
      <p>
        An entry's status shows in its editor's header and in its list. The editor's panel has Save draft and Publish at
        the top, which saves the form and makes it the live copy, and Unpublish at the bottom once there's a live copy.
        Its versions show the current one and the live one until all of them are asked for. Other editors' panels have
        Save at the top and Delete at the bottom. Below 64rem the top is a bar fixed to the bottom of the window, and
        the rest follows the form, but here the panels stay as they are.
      </p>
      <div className='actions'>
        {(['draft', 'published', 'changed'] as const).map((status) => (
          <StatusBadge key={status} status={status} />
        ))}
      </div>
      <PanelSlot.Provider value={null}>
        <ul className='cms-design__panels'>
          {panels.map(({ label, ...panel }) => (
            <li key={label}>
              <h3>{label}</h3>
              <EntryPanel {...panel} />
            </li>
          ))}
        </ul>
      </PanelSlot.Provider>

      <h2>Versions</h2>
      <p>
        Each version in an entry's history links to its page, where its name goes first, with its number under it, and a
        version that went live says who published it last. The page compares the version with the one before it, or with
        another picked, such as the live one, from the older to the newer. It shows a page's move as its Parent, each
        changed field by its path of labels, a long text's words added and removed, a list's items matched by position,
        and entries' titles and files' names for links. As JSON, it shows both versions' values a line at a time, keys
        in order, with the lines added and removed, and a page's parent beside its values.
      </p>
      <Form
        schema={[
          {
            name: 'against',
            label: 'Compare with',
            type: 'select',
            options: {
              placeholder: 'Nothing, so every field counts as added',
              choices: [
                { value: '6', label: 'Version 6' },
                { value: '5', label: 'Launch copy (version 5, live)' },
              ],
            },
          },
          {
            name: 'view',
            label: 'Show changes',
            type: 'radio',
            options: {
              choices: [
                { value: 'fields', label: 'By field' },
                { value: 'json', label: 'As JSON' },
              ],
            },
          },
        ]}
        values={{ against: '6', view: 'json' }}
      />
      <dl className='cms-pairs'>
        <div>
          <dt>Before</dt>
          <dd>Version 6 · Levi · 28 Oct, 14:06</dd>
        </div>
        <div>
          <dt>After</dt>
          <dd>Version 7 (current) · Levi · 29 Oct, 14:07</dd>
        </div>
      </dl>
      <ChangeList changes={sampleChanges} links={sampleLinks} />
      <h3>As JSON</h3>
      <JsonChanges
        before={{ parentId: 'guide', values: sampleBefore }}
        after={{ parentId: 'help', values: sampleAfter }}
      />
      <PanelSlot.Provider value={null}>
        <ul className='cms-design__panels'>
          {versionPanels.map(({ label, ...panel }) => (
            <li key={label}>
              <h3>{label}</h3>
              <VersionPanel {...panel} />
            </li>
          ))}
        </ul>
      </PanelSlot.Provider>

      <h2>Lists</h2>
      <p>
        Every page's panel holds its actions, a list's as well as an editor's. A list's has New at the top, with Bulk
        edit once entries are ticked, then a search on the title field and Filter, which opens core's conditions input
        over the type's fields, then Clear filters once either is set and how many entries the list holds, which is
        announced as it changes. Archive for the ticked entries, which asks first, and the link to the archive are at
        the bottom. In the archive, Restore for the ticked entries is at the top. On a list's page the search and filter
        stay in the URL, and below 64rem the top is the bar, whose Filters opens the rest, but here they stay as they
        are.
      </p>
      <PanelSlot.Provider value={null}>
        <ul className='cms-design__panels'>
          {listPanels.map(({ label, start }) => (
            <li key={label}>
              <h3>{label}</h3>
              <ListPanel start={start} />
            </li>
          ))}
        </ul>
      </PanelSlot.Provider>

      <h2>Bulk editing</h2>
      <p>
        Ticking entries in a list, and the grid that Bulk edit opens them in. Once the whole page is ticked, the line
        above the table offers every entry the list holds, as many as 10,000, which then stay ticked as the list
        changes, until the tab reloads. Select all becomes Untick all in place.
      </p>
      <ul className='cms-design__lines'>
        {tickedLines.map(({ label, ...line }) => (
          <li key={label}>
            <h3>{label}</h3>
            <TickedLine
              {...line}
              onSelectAll={() => toast('Ticks every entry the list holds')}
              onUntickAll={() => toast('Unticks every entry')}
            />
          </li>
        ))}
      </ul>
      <p>
        The grid's cells show their values as the list does. An edited cell is tinted, a refused one is outlined with
        its messages, and a field its conditions hide says so. Specs opens in a dialog. Save and Publish are in the
        grid's panel. Past a hundred ticked, its pages go through them a hundred at a time, asking first before they
        leave edits unsaved.
      </p>
      <table className='cms-table'>
        <thead>
          <tr>
            <th className='cms-table__tick'>
              <label>
                <input
                  type='checkbox'
                  aria-label='Select every entry on this page'
                  ref={(box) => {
                    if (box) box.indeterminate = true
                  }}
                />
              </label>
            </th>
            <th>Name</th>
          </tr>
        </thead>
        <tbody>
          {gridEntries.map(({ id, values }, index) => (
            <tr key={id} className={index === 0 ? 'cms-table__selected' : undefined}>
              <td className='cms-table__tick'>
                <label>
                  <input
                    type='checkbox'
                    aria-label={`Select ${values.name || 'Untitled'}`}
                    defaultChecked={index === 0}
                  />
                </label>
              </td>
              <td>{values.name || 'Untitled'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {grid.rows && <Grid type={gridType} columns={gridColumns} rows={grid.rows} onChange={grid.change} />}
      <Pages
        pagination={{ page: 2, perPage: 100, total: 1240, lastPage: 13 }}
        onPage={(page) => toast(`Opens hundred ${page}`)}
      />
      <div className='actions'>
        <button type='button' className='sorlo-button' onClick={refuse}>
          Refuse the first row
        </button>
      </div>

      <h2>Shared groups</h2>
      <p>
        The type editor lists a type's groups beside its form, at any depth. Its own can become a shared group or give
        way to one, each through a dialog, and a use links to the shared group its fields come from.
      </p>
      <GroupsContext.Provider value={sampleGroups}>
        <PanelSlot.Provider value={null}>
          <ul className='cms-design__panels'>
            {['editable', 'read-only'].map((state) => (
              <li key={state}>
                <h3>{state === 'editable' ? 'In sorlo dev' : 'Read-only'}</h3>
                <Panel label='Details'>
                  <TypeGroups
                    fields={groupFields(state)}
                    editable={state === 'editable'}
                    onMakeShared={(field) => toast(`Opens Make ${field.label} shared`)}
                    onUseShared={(field) => toast(`Opens Use a shared group for ${field.label}`)}
                  />
                </Panel>
              </li>
            ))}
          </ul>
        </PanelSlot.Provider>
      </GroupsContext.Provider>

      <h2>Migrations</h2>
      <p>
        While migrations wait, a notice above every page but Migrations says what that stops: saving entries for the
        site's content migrations, and pages whose tables are behind for the CMS's own. The Migrations page lists what
        waits in the order Run runs it, each content migration with what it does in words, its flags, its TODOs and why
        it doesn't load, then the ones that ran. In sorlo dev its panel has Run, which asks first when what waits
        deletes values, then Check entries once nothing waits. During a run, each migration says where it has got, and a
        line under Run says how far.
      </p>
      <TypesContext.Provider value={migrationTypes}>
        <h3>The notice</h3>
        <MigrationsNotice waiting={[blogWaiting]} editable />
        <MigrationsNotice waiting={[cmsWaiting]} editable />
        <MigrationsNotice waiting={sampleWaiting} editable />
        <MigrationsNotice waiting={[blogWaiting, pagesWaiting]} editable={false} />
        <MigrationsNotice waiting={sampleWaiting} run={runs.running} editable />

        <h3>Waiting</h3>
        <WaitingList waiting={sampleWaiting} />
        <h3>During a run</h3>
        <WaitingList waiting={sampleWaiting.slice(0, 3)} run={runs.running} />
        <h3>Nothing waiting</h3>
        <WaitingList waiting={[]} />

        <h3>How a run ended</h3>
        <RunOutcome run={runs.done} />
        <RunOutcome run={runs.failed} />
        <RunOutcome
          run={{
            ...runs.done,
            status: 'failed',
            failed: { name: null, message: 'Rebuilding the links between entries failed: Connection lost.' },
          }}
        />
        <RunOutcome run={{ ...runs.failed, failed: { name: null, message: 'Connection terminated unexpectedly' } }} />
        <RunOutcome run={runs.done} waiting={1} />

        <PanelSlot.Provider value={null}>
          <ul className='cms-design__panels'>
            {(
              [
                ['Waiting', sampleWaiting.length, undefined],
                ['Running', 3, runs.running],
                ['Rebuilding links', 3, runs.linking],
                ['Nothing waiting', 0, runs.done],
              ] as const
            ).map(([label, waiting, run]) => (
              <li key={label}>
                <h3>{label}</h3>
                <Panel
                  label='Migrations'
                  actions={
                    <MigrationActions
                      waiting={waiting}
                      run={run}
                      onRun={() => toast('Runs the migrations')}
                      onCheck={() => toast('Checks every entry')}
                    />
                  }
                />
              </li>
            ))}
          </ul>
        </PanelSlot.Provider>
        <div className='actions'>
          <button
            type='button'
            className='sorlo-button'
            onClick={async () => {
              const sure = await confirm({
                title: 'Run 4 migrations, deleting values?',
                body: deletionsQuestion(deletionsOf(sampleWaiting, migrationTypes)),
                action: 'Run and delete',
                danger: true,
              })
              toast(sure ? 'Ran them' : 'Cancelled')
            }}
          >
            Ask before running
          </button>
        </div>

        <h3>Ran</h3>
        <RanList ran={sampleRan} />
        <h3>Entries that don't pass</h3>
        <CheckList check={sampleCheck} />
      </TypesContext.Provider>

      <h2>Assistant</h2>
      <p>
        The assistant in a card of its own under each page's panel, headed Assistant with ⋮, which holds New chat and
        the person's chats, and on the Chat page at full width. Each of its tools is a step, a reply renders its
        Markdown as React elements, with no HTML, images or script links, and a reply that ends early says why. While it
        replies, Send is Stop. Below 64rem it opens from the end of the bottom bar, full screen, headed by the chat's
        name. Beside a page, a line above the box says what “this” means there, which is what each message sends: the
        entry or version open, a list's ticked entries or those its search and filter match, a form, or the file last
        opened in the media library. Attach files, a drop anywhere on the chat or a paste into the box attaches files,
        which upload to the media library as they're attached and show above the box as the media field's rows, and in
        the person's message once it's sent, where a file deleted since is a muted row.
      </p>
      <ul className='cms-design__panels'>
        {assistants.map(({ label, assistant, draft }) => (
          <li key={label}>
            <h3>{label}</h3>
            <div className='cms-design__assistant'>
              <TypesContext.Provider value={proposalTypes}>
                <GroupsContext.Provider value={sampleGroups}>
                  <AssistantContext.Provider value={sampleAssistant(assistant, toast)}>
                    <AssistantChat
                      view={{ page: {}, label: 'Kubecon 2026, version 4' }}
                      onCollapse={() => toast('Collapsed the assistant')}
                      draft={draft}
                    />
                  </AssistantContext.Provider>
                </GroupsContext.Provider>
              </TypesContext.Provider>
            </div>
          </li>
        ))}
      </ul>

      <h2>Media cards</h2>
      <ul className='cms-media-grid'>
        {sampleFiles.map((media, index) => (
          <li key={media.id}>
            <MediaCard media={media} chosen={index === 1} onClick={() => toast(`Picked ${media.name}`)} />
          </li>
        ))}
      </ul>

      <h2>Users</h2>
      <p>
        The Users page lists everyone who can sign in, with you marked, then the invites waiting, each with New link and
        Delete, an expired one marked so, and one for a removed person's address saying who it brings back. Someone's
        page has Make a reset link, which shows a link once as a new key shows, and Remove, which asks first, or once
        they're removed, Invite again. Your account's panel has Save, then your other sessions with Sign out everywhere
        else.
      </p>
      <PeopleTable people={samplePeople} me='usr_ada' />
      <InvitesTable invites={sampleInvites} onDelete={(invite) => toast(`Deleted the invite for ${invite.email}`)} />
      <PanelSlot.Provider value={null}>
        <ul className='cms-design__panels'>
          <li>
            <h3>Someone's page</h3>
            <PersonPanel
              person={samplePeople[1]}
              onReset={() => toast('Shows a reset link once')}
              onRemove={() => toast('Asks before removing Alex Kim')}
            />
          </li>
          <li>
            <h3>Someone removed</h3>
            <PersonPanel person={removedPerson} onReset={() => {}} onRemove={() => {}} />
          </li>
          <li>
            <h3>Your account</h3>
            <AccountPanel
              account={{ ...samplePeople[0], otherSessions: 2 }}
              onSave={() => toast('Saved')}
              onSignOut={() => toast('Signed out everywhere else')}
            />
          </li>
        </ul>
      </PanelSlot.Provider>

      <h2>Empty, loading and pages</h2>
      <EmptyState
        icon={<Inbox />}
        action={
          <button type='button' className='sorlo-button sorlo-button--primary' onClick={() => toast('Made one')}>
            Make one
          </button>
        }
      >
        Nothing here yet.
      </EmptyState>
      <Loading />
      <Pages pagination={{ page, perPage: 15, total: 34, lastPage: 3 }} onPage={setPage} />

      <h2>Core's inputs</h2>
      <Form schema={stateSchema} onValuesChange={(values) => setState(values.state)} />
      <div className='actions'>
        <button type='button' className='sorlo-button' onClick={() => form.current?.validate()}>
          Check every input
        </button>
      </div>
      <Form key={state} ref={form} schema={schema} />

      <h2>Core's lists</h2>
      <Form schema={listSamples} values={listValues} />

      <h2>Pickers</h2>
      <Form key={`pickers ${state}`} schema={pickerSchema} inputs={pickerInputs} />
    </div>
  )
}
