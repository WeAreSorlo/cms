import { form, holdsOne, idsOf, media, relationship, relationshipOptions, shared, sharedOptions } from '../src/fields'
import { ContentType, Entry, GroupsContext, TypesContext, cms, errorMessage, pluginInputs, titleOf } from './api'
import { Media, MediaLibrary, Thumbnail } from './media'
import { usePermissions } from './permissions'
import { Badge, Chips, Dialog, EmptyState, IconButton, Loading, Notice, TypeIcon } from './ui'
import { type PickedEntry, type PickedFile, type Pickers, PickersContext, lexical } from '@sorlo/field-lexical'
import { markdown } from '@sorlo/field-markdown'
import Form, { FieldSchema, Input, inputs, useFieldContext } from '@sorlo/forms'
import type { Condition } from '@sorlo/sdk'
import { CircleAlert, Plus, Search, X } from 'lucide-react'
import { type ReactNode, Suspense, lazy, useContext, useEffect, useMemo, useRef, useState } from 'react'

// After a pick or a removal, focus goes back to the picker's Choose button, or once the field is full and Choose has
// gone, to its last remove button. It would drop to the page otherwise, since a pick unmounts the dialog that had it
// and a removal the button.
function useRefocus(id: string) {
  const area = useRef<HTMLDivElement>(null)
  const pending = useRef(false)
  useEffect(() => {
    if (!pending.current) return
    pending.current = false
    const removes = [...(area.current?.querySelectorAll<HTMLElement>('.cms-picked button') ?? [])]
    const target = document.getElementById(id) ?? removes.pop()
    target?.focus()
  })
  return { area, refocus: () => (pending.current = true) }
}

// What a picker shows of a field's value, and how it changes it, with the input's own checks
function useLinks<T>(load: (ids: Array<string>) => Promise<Record<string, T | null>>) {
  const { id: fieldId, schema, options, value, readonly, disabled, handleValidation } = useFieldContext()
  const { area, refocus } = useRefocus(fieldId)
  const ids = idsOf(value)
  // Each linked record by ID, or null once it's been deleted
  const [records, setRecords] = useState<Record<string, T | null>>({})

  useEffect(() => {
    const missing = ids.filter((id) => !(id in records))
    if (missing.length) load(missing).then((found) => setRecords((all) => ({ ...all, ...found })))
  }, [ids.join()])

  const change = (next: Array<string>) =>
    handleValidation(relationship.validateValue(holdsOne(schema) ? next[0] : next, schema))
  const one = holdsOne(schema)

  return {
    area,
    ids,
    records,
    one,
    locked: readonly || disabled,
    // A field that takes one item swaps it, and others take more until they're full
    canAdd: one || typeof options?.maximum !== 'number' || ids.length < options.maximum,
    remove: (id: string) => {
      refocus()
      change(ids.filter((other) => other !== id))
    },
    // Whether the field is now full, which closes its dialog
    add: (id: string, record: T) => {
      setRecords((all) => ({ ...all, [id]: record }))
      change(one ? [id] : [...ids, id])
      const full = one || (typeof options?.maximum === 'number' && ids.length + 1 >= options.maximum)
      if (full) refocus()
      return full
    },
  }
}

// The titles of linked entries, the names of linked files and the labels of linked forms, loaded as they're asked for,
// with null for any that have gone
export function useLinkNames(entries: Array<string>, files: Array<string>, forms: Array<string> = []) {
  const types = useContext(TypesContext)
  const [names, setNames] = useState<Record<string, string | null>>({})
  const requested = useRef(new Set<string>())
  const fresh = (ids: Array<string>) => [...new Set(ids)].filter((id) => !requested.current.has(id))
  const [newEntries, newFiles, newForms] = [fresh(entries), fresh(files), fresh(forms)]

  useEffect(() => {
    if (!newEntries.length && !newFiles.length && !newForms.length) return
    for (const id of [...newEntries, ...newFiles, ...newForms]) requested.current.add(id)
    const name = (found: Array<[string, string | null]>) =>
      setNames((all) => ({ ...all, ...Object.fromEntries(found) }))

    // shortcut: a request for each linked entry, as the relationship picker makes, add a route for many when pages
    // link to hundreds of different entries
    Promise.all(
      newEntries.map(async (id): Promise<[string, string | null]> => {
        const entry: Entry | undefined = await cms
          .entry(id)
          .get({ drafts: true, stored: true })
          .catch(() => undefined)
        const type = entry && types.get(entry.type)
        return [id, type ? `${titleOf(type, entry)}${entry.archivedAt ? ' (archived)' : ''}` : null]
      }),
    ).then(name)

    for (let start = 0; start < newFiles.length; start += 100) {
      const ids = newFiles.slice(start, start + 100)
      cms.media
        .list({ perPage: 100, where: [[{ field: 'id', op: 'in', value: ids }]] })
        .then(({ data }) => name(ids.map((id) => [id, data.find((file) => file.id === id)?.name ?? null])))
        .catch(() => name(ids.map((id) => [id, null])))
    }

    if (newForms.length) {
      cms.forms
        .list()
        .then((forms) => name(newForms.map((id) => [id, forms.find((form) => form.id === id)?.label ?? null])))
        .catch(() => name(newForms.map((id) => [id, null])))
    }
  }, [newEntries.join(), newFiles.join(), newForms.join()])

  return names
}

// Choose, in a dashed area as a list's add button is, which is also what an empty field shows, or Change beside what a
// field of one holds. Named by its text and the field's label, such as Choose Author, since the label alone hides what
// it does.
function ChooseButton({
  id,
  aria,
  labelId,
  change,
  onClick,
}: {
  id: string
  aria: Record<string, any>
  labelId: string
  change: boolean
  onClick: () => void
}) {
  const button = (
    <button
      id={id}
      {...aria}
      aria-labelledby={`${id} ${labelId}`}
      type='button'
      className={change ? 'sorlo-button' : 'sorlo-button sorlo-button--quiet'}
      onClick={onClick}
    >
      {change ? (
        'Change'
      ) : (
        <>
          <Plus /> Choose
        </>
      )}
    </button>
  )
  return change ? button : <div className='cms-add'>{button}</div>
}

// A relationship field: the entries it links to, and a dialog that searches the types it takes for more
function RelationshipPicker() {
  const { id, labelId, aria, label, options } = useFieldContext()
  const types = useContext(TypesContext)
  // The types it links to whose entries the person's roles let them read, which Choose lists
  const { on } = usePermissions()
  const allowed = useMemo(
    () =>
      [...types.values()].filter(
        (type) => (!options?.types?.length || options.types.includes(type.id)) && on(type.name, 'read'),
      ),
    [types, options?.types, on],
  )
  const [open, setOpen] = useState(false)
  const links = useLinks<Entry>(async (ids) => {
    const found = await Promise.all(
      ids.map((id) =>
        cms
          .entry(id)
          .get({ drafts: true, stored: true })
          .catch(() => null),
      ),
    )
    return Object.fromEntries(ids.map((id, index) => [id, found[index]]))
  })

  const title = (id: string) => {
    const entry = links.records[id]
    const type = entry && types.get(entry.type)
    if (entry === undefined) return 'Loading…'
    return type ? `${titleOf(type, entry)}${entry.archivedAt ? ' (archived)' : ''}` : 'A deleted entry'
  }

  return (
    <div ref={links.area} className='sorlo-input__relationship cms-picker'>
      {links.ids.length > 0 && (
        <ul className='cms-picked'>
          {links.ids.map((linked) => {
            const type = links.records[linked] && types.get(links.records[linked]!.type)
            return (
              <li key={linked}>
                {type && <TypeIcon name={type.icon} />}
                <span>{title(linked)}</span>
                {type && <span className='cms-picked__meta'>{type.singular || type.label}</span>}
                {!links.locked && (
                  <IconButton label={`Remove ${title(linked)}`} onClick={() => links.remove(linked)}>
                    <X />
                  </IconButton>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {!links.locked && links.canAdd && allowed.length > 0 && (
        <ChooseButton
          id={id}
          aria={aria}
          labelId={labelId}
          change={links.one && !!links.ids.length}
          onClick={() => setOpen(true)}
        />
      )}
      {open && (
        <Dialog title={`Choose ${label ? label.toLowerCase() : 'an entry'}`} onClose={() => setOpen(false)}>
          <EntrySearch
            types={allowed}
            chosen={links.ids}
            onPick={(entry) => links.add(entry.id, entry) && setOpen(false)}
          />
        </Dialog>
      )}
    </div>
  )
}

// A picker's search, whose label the placeholder stands in for on screen
const entrySearchSchema: Array<FieldSchema> = [
  { name: 'search', label: 'Search', type: 'text', options: { placeholder: 'Search by title' } },
]

// Entries of some types, newest first, searched by their titles, one type at a time
function EntrySearch({
  types,
  chosen,
  onPick,
}: {
  types: Array<ContentType>
  chosen: Array<string>
  onPick: (entry: Entry) => void
}) {
  const [query, setQuery] = useState<Record<string, any>>({})
  const [typeName, setTypeName] = useState(types[0]?.name)
  const [found, setFound] = useState<Array<Entry>>()
  const [error, setError] = useState('')
  const type = types.find((type) => type.name === typeName) ?? types[0]

  useEffect(() => {
    if (!type) return
    const field = type.titleField ? `values.${type.titleField}` : type.slugField && 'slug'
    const where: Array<Array<Condition>> =
      query.search && field ? [[{ field, op: 'contains', value: query.search, ignoreCase: true }]] : []

    // A slow reply to an earlier search mustn't replace a newer one
    let current = true
    cms
      .entries(type.name)
      .drafts()
      .stored()
      .query({ where, order: { createdAt: 'desc' } })
      .paginate(20)
      .then(({ data }) => current && setFound(data))
      .catch((error) => current && setError(errorMessage(error)))
    return () => {
      current = false
    }
  }, [type, query.search])

  if (!type) return <Notice>There are no content types this field can link to.</Notice>
  return (
    <>
      <div className='cms-search'>
        <Form schema={entrySearchSchema} onValuesChange={setQuery} />
        {types.length > 1 && (
          <Chips
            label='Type'
            choices={types.map((each) => ({ value: each.name, label: each.label }))}
            value={type.name}
            onChange={setTypeName}
          />
        )}
      </div>
      {error && <Notice tone='danger'>{error}</Notice>}
      {!found && !error && <Loading />}
      {found?.length === 0 && (
        <EmptyState icon={<Search />}>{query.search ? 'Nothing matches.' : 'Nothing here yet.'}</EmptyState>
      )}
      {!!found?.length && (
        <ul className='cms-pick-list'>
          {found.map((entry) => (
            <li key={entry.id}>
              {/* Chosen ones stay focusable, so focus stays on the one just picked while the dialog takes more */}
              <button
                type='button'
                aria-disabled={chosen.includes(entry.id) || undefined}
                onClick={() => !chosen.includes(entry.id) && onPick(entry)}
              >
                {titleOf(type, entry)}
                {chosen.includes(entry.id) && <Badge tone='accent'>Chosen</Badge>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

// A media field: the files it links to, and the media library to choose more from or upload them to
function MediaPicker() {
  const { id, labelId, aria, label, options } = useFieldContext()
  // Choosing a file browses the media library, which needs its Read
  const browses = usePermissions().has('media.read')
  const [open, setOpen] = useState(false)
  const links = useLinks<Media>(async (ids) => {
    const { data } = await cms.media.list({ perPage: 100, where: [[{ field: 'id', op: 'in', value: ids }]] })
    return Object.fromEntries(ids.map((id) => [id, data.find((file) => file.id === id) ?? null]))
  })

  return (
    <div ref={links.area} className='sorlo-input__media cms-picker'>
      {links.ids.length > 0 && (
        <ul className='cms-picked'>
          {links.ids.map((linked) => {
            const file = links.records[linked]
            return (
              <li key={linked}>
                {file && <Thumbnail media={file} />}
                <span>{file === undefined ? 'Loading…' : (file?.name ?? 'A deleted file')}</span>
                {!links.locked && (
                  <IconButton label={`Remove ${file?.name ?? 'the file'}`} onClick={() => links.remove(linked)}>
                    <X />
                  </IconButton>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {!links.locked && links.canAdd && browses && (
        <ChooseButton
          id={id}
          aria={aria}
          labelId={labelId}
          change={links.one && !!links.ids.length}
          onClick={() => setOpen(true)}
        />
      )}
      {open && (
        <Dialog title={`Choose ${label ? label.toLowerCase() : 'a file'}`} onClose={() => setOpen(false)}>
          <MediaLibrary
            pick={{
              types: options?.types,
              chosen: links.ids,
              onPick: (file) => links.add(file.id, file) && setOpen(false),
            }}
          />
        </Dialog>
      )}
    </div>
  )
}

// It holds the name of every icon, a large list, so it loads with the dialog
const IconSearch = lazy(() => import('./iconSearch'))

// The type editor's Icon setting: the icon it names, and a dialog that searches Lucide's icons for another
function IconPicker() {
  const { id, labelId, aria, label, schema, value, readonly, disabled, handleValidation } = useFieldContext()
  const { area, refocus } = useRefocus(id)
  const [open, setOpen] = useState(false)
  const change = (name: string) => {
    refocus()
    handleValidation(inputs.text.validateValue(name, schema))
  }

  return (
    <div ref={area} className='sorlo-input__icon cms-picker'>
      {value && (
        <ul className='cms-picked'>
          <li>
            <TypeIcon name={value} />
            <span>{value}</span>
            {!readonly && !disabled && (
              <IconButton label={`Remove ${value}`} onClick={() => change('')}>
                <X />
              </IconButton>
            )}
          </li>
        </ul>
      )}
      {!readonly && !disabled && (
        <ChooseButton id={id} aria={aria} labelId={labelId} change={!!value} onClick={() => setOpen(true)} />
      )}
      {open && (
        <Dialog title={`Choose ${label ? label.toLowerCase() : 'an icon'}`} onClose={() => setOpen(false)}>
          <Suspense fallback={<Loading />}>
            <IconSearch
              chosen={value}
              onPick={(name) => {
                change(name)
                setOpen(false)
              }}
            />
          </Suspense>
        </Dialog>
      )}
    </div>
  )
}

// A form field: one of the forms made in the admin, by its label, with those taking no submissions marked closed
function FormPicker() {
  const { id, aria, schema, required, value, readonly, disabled, handleValidation } = useFieldContext()
  const [forms, setForms] = useState<Array<{ id: string; label: string; open: boolean }>>()
  const [problem, setProblem] = useState('')
  useEffect(() => {
    cms.forms.list().then(setForms, (error) => setProblem(errorMessage(error)))
  }, [])
  const known = !value || forms?.some((each) => each.id === value)
  // Until the forms load, or when they can't, the one it holds is named as that
  const unknown = forms ? 'A form that no longer exists' : problem ? "A form that couldn't be loaded" : 'Loading…'

  return (
    <>
      <div className='sorlo-input__select'>
        <select
          className='sorlo-input'
          id={id}
          {...aria}
          value={value ?? ''}
          required={required}
          disabled={disabled || readonly}
          onChange={(event) => handleValidation(form.validateValue(event.target.value || null, schema))}
        >
          <option value=''>None</option>
          {!known && <option value={value}>{unknown}</option>}
          {forms?.map((each) => (
            <option key={each.id} value={each.id}>
              {each.open ? each.label : `${each.label} (closed)`}
            </option>
          ))}
        </select>
      </div>
      {problem && (
        <p className='cms-problem' role='alert'>
          <CircleAlert /> Couldn't load the forms. {problem}
        </p>
      )}
    </>
  )
}

// The rich text fields' media library and entry search, each in a dialog, as the media and relationship fields open
// theirs. An editor asks for a pick and gets the file or entry chosen, or nothing once the dialog closes.
export function RichTextPickers({ children }: { children: ReactNode }) {
  const types = useContext(TypesContext)
  // Links go to entries the person can read, and files come from the library, which needs its Read
  const { has, on } = usePermissions()
  const [open, setOpen] = useState<{ kind: 'media' | 'entry'; done: (picked: any) => void }>()
  const pickers = useMemo<Pickers>(
    () => ({
      media: () => new Promise<PickedFile | null>((done) => setOpen({ kind: 'media', done })),
      entry: () => new Promise<PickedEntry | null>((done) => setOpen({ kind: 'entry', done })),
      files: async (ids) => {
        const { data } = await cms.media.list({ perPage: 100, where: [[{ field: 'id', op: 'in', value: ids }]] })
        return Object.fromEntries(ids.map((id) => [id, data.find((file) => file.id === id) ?? null]))
      },
    }),
    [],
  )
  const close = (picked: PickedFile | PickedEntry | null) => {
    open?.done(picked)
    setOpen(undefined)
  }

  return (
    <PickersContext.Provider value={pickers}>
      {children}
      {open?.kind === 'media' && (
        <Dialog title='Insert a file' onClose={() => close(null)}>
          {has('media.read') ? (
            <MediaLibrary pick={{ chosen: [], onPick: (file) => close(file) }} />
          ) : (
            <Notice>Your roles don't let you see the media library.</Notice>
          )}
        </Dialog>
      )}
      {open?.kind === 'entry' && (
        <Dialog title='Link to an entry' onClose={() => close(null)}>
          <EntrySearch
            types={[...types.values()].filter((type) => on(type.name, 'read'))}
            chosen={[]}
            onPick={(entry) => close({ id: entry.id, title: titleOf(types.get(entry.type)!, entry) })}
          />
        </Dialog>
      )}
    </PickersContext.Provider>
  )
}

// The type editor's Icon setting, whose value is text: the name of one of Lucide's icons
export const iconInput: Input = { ...inputs.text, default: IconPicker }

// The CMS's inputs with their pickers, for the forms that edit entries, content types and shared groups. The schema
// builder offers a Shared group field while there's a shared group to use, other than the one it's building.
export function useInputs(building?: string) {
  const types = useContext(TypesContext)
  const groups = useContext(GroupsContext)
  return useMemo<Record<string, Input>>(() => {
    const usable = [...groups.values()].filter((group) => group.id !== building)
    return {
      relationship: {
        ...relationship,
        optionFields: () => relationshipOptions(types.values()),
        default: RelationshipPicker,
      },
      media: { ...media, default: MediaPicker },
      form: { ...form, default: FormPicker },
      markdown,
      lexical,
      ...pluginInputs,
      // Types expand their uses into groups, so no form ever renders one
      ...(usable.length
        ? { shared: { ...shared, optionFields: () => sharedOptions(usable), default: () => null } }
        : {}),
    }
  }, [types, groups, building])
}
