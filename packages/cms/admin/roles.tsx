import {
  type FieldLevel,
  type RoleAction,
  type RoleType,
  type TypeGrant,
  areaRows,
  areasWithNeeds,
  columns,
  fieldLevels,
  levelLabels,
  needing,
  roleActions,
  roleAreas,
  roleTypeOf,
  roleTypes,
  settings,
  typesOf,
  withNeeds,
} from '../src/roleFields'
import { roleSchema } from '../src/schemas'
import { TypesContext, cms, errorMessage, reportOf, shortDate } from './api'
import { usePermissions } from './permissions'
import { Badge, Loading, Notice, PageHeader, Panel, focusInvalid, useConfirm, useToast } from './ui'
import Form, { FormHandle, inputs, useFieldContext } from '@sorlo/forms'
import type { Role } from '@sorlo/sdk'
import { ChevronDown, ChevronRight, Plus, Trash2 } from 'lucide-react'
import { useContext, useEffect, useRef, useState } from 'react'

// Roles: what each lets people do, on types and in the CMS's other areas. Admin is the CMS's own and can do everything.
// People only make, change and give roles within what they can do themselves, which the server checks.

// Actions as words, such as create, read, update, in the columns' order
const actionWords = (actions: Array<string>) =>
  columns
    .filter((column) => actions.includes(column.action))
    .map((column) => column.label.toLowerCase())
    .join(', ') || 'nothing'

// What a role lets people do, in words: each row of types, then the media library's and forms', then its settings
function Summary({ role }: { role: Role }) {
  const types = useContext(TypesContext)
  if (role.builtIn) return <>Everything, including what the CMS adds later</>
  const typeName = (id: string) =>
    id === '*' ? 'Every type' : ([...types.values()].find((type) => type.id === id)?.label ?? 'A removed type')
  const rows = role.types.map((grant) => {
    const ruled = Object.keys(grant.fields ?? {}).length || (grant.otherFields ?? 'edit') !== 'edit'
    return `${typeName(grant.type)}: ${actionWords(grant.actions)}${ruled ? ', with field rules' : ''}`
  })
  const areas = areaRows.flatMap((row) => {
    const actions = roleActions.filter((action) => row.cells[action] && role.areas.includes(row.cells[action]))
    return actions.length ? [`${row.label}: ${actionWords(actions)}`] : []
  })
  const on = settings.filter((setting) => role.areas.includes(setting.value)).map((setting) => setting.label)
  return <>{[...rows, ...areas, ...on].join('. ') || 'Nothing yet'}</>
}

// One box of a role's tables, which shows as part ticked when only some of what it stands for is, and paler when a
// type follows Every type
function Tick({
  label,
  checked,
  mixed = false,
  inherited = false,
  disabled,
  onChange,
}: {
  label: string
  checked: boolean
  mixed?: boolean
  inherited?: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <input
      type='checkbox'
      className={inherited ? 'cms-role__inherited' : undefined}
      aria-label={label}
      checked={checked}
      ref={(box) => void (box && (box.indeterminate = mixed))}
      disabled={disabled}
      onChange={(event) => onChange(event.target.checked)}
    />
  )
}

// What a row gives one of a type's fields before its actions cap it: its own level, or for a field it doesn't name,
// hidden when restricted and otherwise Other fields', edit unless the row says
const ruledLevel = (row: TypeGrant | undefined, field: RoleType['fields'][number]): FieldLevel =>
  row?.fields?.[field.id] ?? (field.restricted ? 'hidden' : (row?.otherFields ?? 'edit'))

// The choice for one of a type's fields: following Other fields, which a restricted field never does, until the row
// names it, then Hidden, Read only or Edit. Other fields itself has the three.
function LevelPick({
  label,
  value,
  inherit,
  inherited,
  disabled,
  noHidden,
  onChange,
}: {
  label: string
  value: FieldLevel | 'inherit'
  // The first choice, saying what a field the row doesn't name gets, or none for Other fields
  inherit?: string
  inherited: boolean
  disabled?: boolean
  noHidden?: boolean
  onChange: (level: FieldLevel | 'inherit') => void
}) {
  return (
    <div className='sorlo-input__select'>
      <select
        className={`sorlo-input${inherited ? ' cms-role__inherited' : ''}`}
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value as FieldLevel | 'inherit')}
      >
        {inherit && <option value='inherit'>{inherit}</option>}
        {fieldLevels
          .filter((level) => !noHidden || level !== 'hidden')
          .map((level) => (
            <option key={level} value={level}>
              {levelLabels[level]}
            </option>
          ))}
      </select>
    </div>
  )
}

// A header box over boxes: ticked when they all are, part ticked when some are
const allOf = (states: Array<boolean>) => ({
  checked: states.length > 0 && states.every(Boolean),
  mixed: states.some(Boolean) && !states.every(Boolean),
})

// A role's table of types by actions: Every type first, whose row covers types added later, then each of the site's
// types, which follows it, shown paler, until one of its boxes changes, giving it its own row, which Reset takes away
function RoleTypesTable() {
  const { schema, value, readonly, disabled, labelId, handleValidation } = useFieldContext()
  const types = typesOf(schema)
  const rows: Array<TypeGrant> = Array.isArray(value) ? value : []
  const locked = readonly || disabled
  // The types whose fields show
  const [open, setOpen] = useState<Array<string>>([])
  const every = rows.find((row) => row.type === '*')?.actions ?? []
  const ownOf = (id: string) => rows.find((row) => row.type === id)
  const shown = (id: string) => (id === '*' ? every : (ownOf(id)?.actions ?? every))

  // Every type first, then the types in the site's order
  const order = ['*', ...types.map((type) => type.id)]
  const set = (next: Array<TypeGrant>) =>
    handleValidation(
      roleTypes.validateValue(
        next.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type)),
        schema,
      ),
    )
  // Rows with these actions for some types, each brought or taken with what it needs
  const withRows = (ids: Array<string>, change: (actions: Array<RoleAction>) => Array<RoleAction>) => [
    ...rows.filter((row) => !ids.includes(row.type)),
    ...ids.map((id) => ({ ...ownOf(id), type: id, actions: change(shown(id)) })),
  ]
  // A type's row with a field's level, or with none, Other fields', which gives a type that follows Every type its own.
  // A field set to inherit leaves the row's fields, so it follows Other fields again.
  const withLevel = (id: string, field: string | undefined, level: FieldLevel | 'inherit') => {
    if (level === 'inherit' && !ownOf(id)) return rows
    const row = ownOf(id) ?? { type: id, actions: every }
    const { [field ?? '']: _, ...named } = row.fields ?? {}
    return [
      ...rows.filter((each) => each.type !== id),
      !field
        ? { ...row, otherFields: level as FieldLevel }
        : { ...row, fields: level === 'inherit' ? named : { ...named, [field]: level } },
    ]
  }
  const toggled = (action: RoleAction, on: boolean) => (actions: Array<RoleAction>) =>
    on ? withNeeds([...actions, action]) : actions.filter((each) => !needing(action).includes(each))
  // A column's box sets it on Every type and on each type with its own row
  const owned = rows.map((row) => row.type).filter((id) => id !== '*')

  const label = (id: string) => (id === '*' ? 'Every type' : types.find((type) => type.id === id)!.label)
  return (
    <div className='cms-table-wrap'>
      <table className='cms-table cms-role-table' aria-labelledby={labelId}>
        <thead>
          <tr>
            <th scope='col'>
              <span className='cms-visually-hidden'>Type</span>
            </th>
            {columns.map((column) => (
              <th key={column.action} scope='col'>
                <span>{column.label}</span>
                <Tick
                  label={`${column.label} on every type`}
                  {...allOf(order.map((id) => shown(id).includes(column.action)))}
                  disabled={locked}
                  onChange={(on) => set(withRows(['*', ...owned], toggled(column.action, on)))}
                />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {order.flatMap((id) => {
            const own = id === '*' || !!ownOf(id)
            const type = types.find((each) => each.id === id)
            const expanded = open.includes(id)
            const row = ownOf(id)
            const other = row?.otherFields ?? 'edit'
            const fieldsRow = type && expanded && (
              <tr key={`${id} fields`} className='cms-role-table__fields'>
                <td colSpan={columns.length + 1}>
                  <table id={`role-fields-${id}`} className='cms-role-fields'>
                    <caption className='cms-visually-hidden'>{type.label}’s fields</caption>
                    <thead>
                      <tr>
                        <th scope='col'>Field</th>
                        <th scope='col'>Access</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...type.fields, undefined].map((field) => {
                        const name = field ? field.label : 'Other fields'
                        // What the field gets while the row doesn't name it, as grantsOf works it out
                        const unnamed = field?.restricted ? 'hidden' : other
                        const follows = field?.title && unnamed === 'hidden' ? 'read' : unnamed
                        const note = field
                          ? [
                              field.restricted && 'Restricted: hidden unless a role names it',
                              field.title && 'Its title, which names its entries, so never hidden',
                            ]
                              .filter(Boolean)
                              .join('. ')
                          : 'Fields it doesn’t name, including fields added later'
                        return (
                          <tr key={field?.id ?? ''} className={field ? undefined : 'cms-role-fields__other'}>
                            <th scope='row'>
                              {name}
                              {note && <span className='cms-role-table__note'>{note}</span>}
                            </th>
                            <td>
                              <LevelPick
                                label={`${name} on ${type.label}`}
                                value={field ? (row?.fields?.[field.id] ?? 'inherit') : other}
                                inherit={
                                  field &&
                                  `${field.restricted ? 'Restricted' : 'Same as other fields'} (${levelLabels[follows]})`
                                }
                                inherited={!own}
                                disabled={locked}
                                noHidden={field?.title}
                                onChange={(level) => set(withLevel(id, field?.id, level))}
                              />
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                  {!shown(id).some((action) => action === 'create' || action === 'update') && (
                    <p className='cms-role-table__note'>
                      Without Create or Update, this role's fields are read only at most, and without Read, hidden.
                    </p>
                  )}
                </td>
              </tr>
            )
            return [
              <tr key={id} className={id === '*' ? 'cms-role-table__every' : undefined}>
                <th scope='row'>
                  <span className='cms-role-table__row'>
                    <Tick
                      label={`Everything on ${label(id)}`}
                      {...allOf(roleActions.map((action) => shown(id).includes(action)))}
                      inherited={!own}
                      disabled={locked}
                      onChange={(on) => set(withRows([id], () => (on ? [...roleActions] : [])))}
                    />
                    <span>
                      {label(id)}
                      <span className='cms-role-table__note'>
                        {id === '*' ? (
                          'Including types added later'
                        ) : own ? (
                          <>
                            Its own ·{' '}
                            <button
                              type='button'
                              className='cms-role-table__reset'
                              disabled={locked}
                              onClick={() => set(rows.filter((row) => row.type !== id))}
                            >
                              Reset
                            </button>
                          </>
                        ) : (
                          'Same as every type'
                        )}
                      </span>
                      {type && (
                        <button
                          type='button'
                          className='cms-role-table__reset'
                          aria-expanded={expanded}
                          aria-controls={`role-fields-${id}`}
                          onClick={() => setOpen(expanded ? open.filter((each) => each !== id) : [...open, id])}
                        >
                          {expanded ? <ChevronDown /> : <ChevronRight />} Fields
                        </button>
                      )}
                    </span>
                  </span>
                </th>
                {columns.map((column) => (
                  <td key={column.action}>
                    <Tick
                      label={`${column.label} ${label(id)}`}
                      checked={shown(id).includes(column.action)}
                      inherited={!own}
                      disabled={locked}
                      onChange={(on) => set(withRows([id], toggled(column.action, on)))}
                    />
                  </td>
                ))}
              </tr>,
              fieldsRow,
            ]
          })}
        </tbody>
      </table>
    </div>
  )
}

// A role's areas: the media library and forms in the same columns as types, with a dash where nothing applies, then
// the rest of the admin as settings, each on or off
function RoleAreasTable() {
  const { schema, value, readonly, disabled, labelId, handleValidation } = useFieldContext()
  const areas: Array<string> = Array.isArray(value) ? value : []
  const locked = readonly || disabled
  const set = (next: Array<string>) => handleValidation(roleAreas.validateValue(next, schema))
  const toggle = (some: Array<string>, on: boolean) =>
    set(
      on
        ? areasWithNeeds([...areas, ...some])
        : areas.filter((area) => !some.some((each) => needing(each).includes(area))),
    )
  const cellsOf = (row: (typeof areaRows)[number]) => roleActions.flatMap((action) => row.cells[action] ?? [])
  const column = (action: RoleAction) => areaRows.flatMap((row) => row.cells[action] ?? [])
  return (
    <div aria-labelledby={labelId} role='group'>
      <div className='cms-table-wrap'>
        <table className='cms-table cms-role-table'>
          <thead>
            <tr>
              <th scope='col'>
                <span className='cms-visually-hidden'>Area</span>
              </th>
              {columns.map((each) => (
                <th key={each.action} scope='col'>
                  <span>{each.label}</span>
                  <Tick
                    label={`${each.label} on media, forms and submissions`}
                    {...allOf(column(each.action).map((area) => areas.includes(area)))}
                    disabled={locked}
                    onChange={(on) => toggle(column(each.action), on)}
                  />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {areaRows.map((row) => (
              <tr key={row.name}>
                <th scope='row'>
                  <span className='cms-role-table__row'>
                    <Tick
                      label={`Everything on ${row.label}`}
                      {...allOf(cellsOf(row).map((area) => areas.includes(area)))}
                      disabled={locked}
                      onChange={(on) => toggle(cellsOf(row), on)}
                    />
                    <span>
                      {row.label}
                      <span className='cms-role-table__note'>{row.note}</span>
                    </span>
                  </span>
                </th>
                {columns.map((each) => {
                  const area = row.cells[each.action]
                  return (
                    <td key={each.action}>
                      {area ? (
                        <Tick
                          label={`${each.label} ${row.label}`}
                          checked={areas.includes(area)}
                          disabled={locked}
                          onChange={(on) => toggle([area], on)}
                        />
                      ) : (
                        <span className='cms-role-table__dash' aria-label="Doesn't apply">
                          —
                        </span>
                      )}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className='cms-role-settings'>
        {settings.map((setting) => (
          <li key={setting.value}>
            <label>
              <input
                type='checkbox'
                checked={areas.includes(setting.value)}
                disabled={locked}
                onChange={(event) => toggle([setting.value], event.target.checked)}
              />
              <span>
                {setting.label}
                <span className='cms-role-table__note'>{setting.note}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
    </div>
  )
}

// The role form's inputs: core's, and the two tables
const roleInputs = {
  ...inputs,
  roleTypes: { ...roleTypes, default: RoleTypesTable },
  roleAreas: { ...roleAreas, default: RoleAreasTable },
}

// The restricted fields no role but Admin shows yet, which only a role whose row names them can
function Unseen({ roles }: { roles: Array<Role> }) {
  const types = useContext(TypesContext)
  const unseen = [...types.values()].flatMap((type) =>
    roleTypeOf(type)
      .fields.filter((field) => field.restricted)
      .filter(
        (field) =>
          !roles.some((role) =>
            role.types.some(
              (grant) =>
                grant.type === type.id && grant.actions.includes('read') && ruledLevel(grant, field) !== 'hidden',
            ),
          ),
      )
      .map((field) => `${field.label} on ${type.label}`),
  )
  if (!unseen.length) return null
  return (
    <Notice tone='warning'>
      Only Admin can see {unseen.join(', ')}, since {unseen.length === 1 ? "it's" : "they're"} restricted. A role shows
      a restricted field when its row for the type names it.
    </Notice>
  )
}

// Every role, Admin first, with what each lets people do and who has it
export function RoleList() {
  const [roles, setRoles] = useState<Array<Role>>()
  const [error, setError] = useState('')
  const { has } = usePermissions()

  useEffect(() => {
    cms.roles
      .list()
      .then(setRoles)
      .catch((error) => setError(errorMessage(error)))
  }, [])

  const newRole = has('roles') && (
    <a className='sorlo-button sorlo-button--primary' href='#/roles/new'>
      <Plus /> New role
    </a>
  )

  return (
    <>
      <PageHeader title='Roles' />
      <Panel label='Roles' actions={newRole} />
      <p>
        Someone can do what any of their roles lets them. A role for every type covers types added later too, and nobody
        gives a role more than they can do themselves.
      </p>
      {error && <Notice tone='danger'>{error}</Notice>}
      {roles && <Unseen roles={roles} />}
      {!roles && !error && <Loading />}
      {!!roles?.length && (
        <div className='cms-table-wrap'>
          <table className='cms-table'>
            <thead>
              <tr>
                <th>Name</th>
                <th>Lets people</th>
                <th>People</th>
              </tr>
            </thead>
            <tbody>
              {roles.map((role) => (
                <tr key={role.id}>
                  <td>
                    <span className='cms-badges'>
                      <a href={`#/roles/${role.id}`}>{role.name}</a>
                      {role.builtIn && <Badge>Built in</Badge>}
                    </span>
                  </td>
                  <td>
                    <Summary role={role} />
                  </td>
                  <td>{role.people.length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}

// Make a role, or change one's name, description and grants. Admin's page shows what it is, with no form.
export function RoleEditor({ role: loaded }: { role?: Role }) {
  const types = useContext(TypesContext)
  const form = useRef<FormHandle>(null)
  // Around the form, for finding the fields that stop a save
  const area = useRef<HTMLFieldSetElement>(null)
  const confirm = useConfirm()
  const toast = useToast()
  const { has } = usePermissions()
  const [role, setRole] = useState(loaded)
  // Rows for types since removed, and rules for fields since removed, go when it's saved, as the form can't show them
  const byId = new Map([...types.values()].map((type) => [type.id, type]))
  const gone = (loaded?.types ?? []).filter((grant) => grant.type !== '*' && !byId.has(grant.type))
  const fieldsOf = (grant: TypeGrant) => new Set(byId.get(grant.type)?.fields.map((field) => field.id))
  const goneFields = (loaded?.types ?? []).flatMap((grant) =>
    byId.has(grant.type) ? Object.keys(grant.fields ?? {}).filter((id) => !fieldsOf(grant).has(id)) : [],
  )
  const [shown] = useState(() => ({
    name: loaded?.name,
    description: loaded?.description ?? '',
    types: (loaded?.types ?? [{ type: '*', actions: ['read'] }])
      .filter((grant) => grant.type === '*' || byId.has(grant.type))
      .map((grant) =>
        grant.fields
          ? {
              ...grant,
              fields: Object.fromEntries(Object.entries(grant.fields).filter(([id]) => fieldsOf(grant).has(id))),
            }
          : grant,
      ),
    areas: loaded?.areas ?? [],
  }))
  const [values, setValues] = useState<Record<string, any>>(shown)
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState<string>()
  const schema = roleSchema([...types.values()].map(roleTypeOf))

  // Run an action, showing what went wrong if it fails. The buttons stay enabled, so the focused one keeps focus, and
  // a second click is ignored here instead.
  const act = async (name: string, action: () => Promise<unknown>) => {
    if (busy) return
    setBusy(name)
    setProblem('')
    try {
      await action()
    } catch (error) {
      setProblem(errorMessage(error))
    } finally {
      setBusy(undefined)
    }
  }

  const showInvalid = () => focusInvalid(area.current).then(setProblem)

  const save = () =>
    act('save', async () => {
      if (!form.current?.validate().isValid) return showInvalid()
      try {
        const changes = values as Parameters<typeof cms.roles.create>[0]
        const saved = role ? await cms.roles.update(role.id, changes) : await cms.roles.create(changes)
        if (!role) return void (location.hash = `#/roles/${saved.id}`)
        toast('Saved')
        setRole(saved)
      } catch (error) {
        const report = reportOf(error)
        if (!report) throw error
        form.current?.applyReport(report)
        return showInvalid()
      }
    })

  const remove = async () => {
    if (!role) return
    const count = role.people.length
    const sure = await confirm({
      title: `Delete ${role.name}?`,
      body: count
        ? `${count === 1 ? 'The person who has it loses' : `The ${count} people who have it lose`} what it lets them do, unless another of their roles does too.`
        : 'Nobody has it.',
      action: 'Delete',
      danger: true,
    })
    if (!sure) return
    act('delete', async () => {
      await cms.roles.delete(role.id)
      toast(`Deleted ${role.name}`)
      location.hash = '#/roles'
    })
  }

  const people = role && (
    <section>
      <h2>People</h2>
      <p>
        {role.people.length
          ? role.people.map((person, index) => (
              <span key={person.id}>
                {index > 0 && ', '}
                <a href={`#/users/${person.id}`}>{person.name}</a>
              </span>
            ))
          : 'Nobody has it yet. Give it on someone’s page, or with an invite.'}
      </p>
    </section>
  )

  if (role?.builtIn) {
    return (
      <div>
        <PageHeader back={{ href: '#/roles', label: 'Roles' }} title={role.name} meta={<Badge>Built in</Badge>} />
        <p>{role.description}</p>
        <Notice>
          Admin is the CMS's own role, so it can't be changed or deleted, and the last person who has it keeps it.
        </Notice>
        <Panel label={`About ${role.name}`}>{people}</Panel>
      </div>
    )
  }

  return (
    <div>
      <PageHeader back={{ href: '#/roles', label: 'Roles' }} title={role ? role.name : 'New role'} />
      {gone.length > 0 && (
        <Notice tone='warning'>
          {gone.length === 1 ? 'A row is' : `${gone.length} rows are`} for a type that's since been removed, which goes
          when you save.
        </Notice>
      )}
      {goneFields.length > 0 && (
        <Notice tone='warning'>
          {goneFields.length === 1 ? 'A field rule is' : `${goneFields.length} field rules are`} for a field that's
          since been removed, which goes when you save.
        </Notice>
      )}
      <fieldset ref={area} className='cms-lock' disabled={!has('roles')}>
        <Form ref={form} schema={schema} values={shown} inputs={roleInputs} onValuesChange={setValues} />
      </fieldset>

      <Panel
        label='About this role'
        problem={problem}
        actions={
          has('roles') && (
            <button
              type='button'
              className='sorlo-button sorlo-button--primary'
              aria-busy={busy === 'save'}
              onClick={save}
            >
              {role ? (busy === 'save' ? 'Saving…' : 'Save') : busy === 'save' ? 'Creating…' : 'Create role'}
            </button>
          )
        }
        footer={
          role &&
          has('roles') && (
            <button type='button' className='sorlo-button sorlo-button--danger' onClick={remove}>
              <Trash2 /> Delete
            </button>
          )
        }
      >
        {people}
        {role && (
          <section>
            <h2>Changed</h2>
            <p>{shortDate(role.updatedAt)}</p>
          </section>
        )}
      </Panel>
    </div>
  )
}

// Open a role by its id
export function RolePage({ id }: { id: string }) {
  const [role, setRole] = useState<Role>()
  const [error, setError] = useState('')
  useEffect(() => {
    cms.roles
      .get(id)
      .then(setRole)
      .catch((error) => setError(errorMessage(error)))
  }, [id])
  if (error) return <Notice tone='danger'>{error}</Notice>
  return role ? <RoleEditor role={role} /> : <Loading />
}
