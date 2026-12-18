import { ContentType, Entry, cms, errorMessage, shortDate, titleOf, usePageView } from './api'
import { usePermissions } from './permissions'
import {
  EmptyState,
  Loading,
  Notice,
  PageHeader,
  Pages,
  Pagination,
  Panel,
  StatusBadge,
  useConfirm,
  useListQuery,
  useToast,
} from './ui'
import Form, { FieldSchema } from '@sorlo/forms'
import { Replace, Search } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

// Search across every type's drafts, at #/search?q=lamp&types=blog,docs, from the nav's search box, with its types and
// find and replace in its panel, which saves a draft of each entry it changes, as POST /v1/replace does
export function SearchPage({ query, types }: { query: string; types: Map<string, ContentType> }) {
  const list = useListQuery(query)
  const { params, page, setPage } = list
  const text = params.get('q') ?? ''
  const named = params.get('types') ?? ''
  const replace = params.get('replace') ?? ''
  const [found, setFound] = useState<{ data: Array<Entry>; pagination: Pagination }>()
  const [error, setError] = useState('')
  const [reloads, setReloads] = useState(0)
  // Such as Replaced in 120 entries…, while a replace runs, and what it couldn't change once it's done
  const [progress, setProgress] = useState('')
  const [failed, setFailed] = useState<Array<string>>([])
  const confirm = useConfirm()
  const toast = useToast()
  usePageView(null)
  // Search goes through the types the person can read, and Replace, which saves drafts, the ones they can update, each
  // through the fields their roles let them see, and for Replace, change
  const { on, locked } = usePermissions()
  const readable = [...types.values()].filter((type) => on(type.name, 'read'))
  const updates = readable.some((type) => on(type.name, 'update'))
  const ruled = readable.some((type) => on(type.name, 'update') && locked(type.name).length)

  const schema = useMemo<Array<FieldSchema>>(
    () => [
      {
        name: 'types',
        label: 'Types',
        type: 'select',
        instructions: 'Every type if none are chosen.',
        options: {
          multiple: true,
          choices: readable.map((type) => ({ value: type.name, label: type.label })),
        },
      },
      ...(updates
        ? [
            {
              name: 'replace',
              label: 'Replace with',
              type: 'text',
              instructions: "Replace swaps what's searched for this, exactly as written, capitals included.",
            },
          ]
        : []),
    ],
    [types, updates, readable.length],
  )
  const values = useMemo(
    () => ({
      types: (list.shown.get('types') ?? '').split(',').filter(Boolean),
      replace: list.shown.get('replace') ?? '',
    }),
    [list.shown],
  )
  const change = (next: Record<string, any>) => {
    const written = new URLSearchParams(params)
    written.set('types', (next.types ?? []).join(','))
    written.set('replace', next.replace ?? '')
    list.write(written)
  }

  const typesOf = named ? named.split(',').filter((name) => types.has(name)) : undefined
  useEffect(() => {
    if (!text.trim()) return setFound(undefined)
    // A slow reply to an earlier search mustn't replace a newer one
    let current = true
    cms
      .search(text, { types: typesOf, page, perPage: 20, drafts: true })
      .then((reply) => {
        if (!current) return
        setFound(reply as { data: Array<Entry>; pagination: Pagination })
        setError('')
      })
      .catch((error) => current && setError(errorMessage(error)))
    return () => {
      current = false
    }
  }, [text, named, page, reloads])

  // Goes through every entry that holds the text, 100 at a time, each saved as a draft
  const replaceAll = async () => {
    if (progress || !text || text === replace) return
    const asked = await confirm({
      title: `Replace “${text}”?`,
      body:
        `Each entry whose text holds “${text}” exactly as written, capitals included, gets a new draft with ` +
        `${replace ? `“${replace}”` : 'nothing'} in its place. What's live stays as it is until each is published, ` +
        'and types without drafts are left out' +
        (ruled ? ', as are the fields your roles don’t let you edit.' : '.'),
      action: 'Replace',
    })
    if (!asked) return
    let after: string | undefined
    let changed = 0
    const refused: Array<string> = []
    try {
      do {
        setProgress(`Replacing… ${changed.toLocaleString()} changed`)
        const reply = await cms.replace({ find: text, replace, types: typesOf, after })
        for (const result of reply.data) {
          if ('data' in result) changed++
          else refused.push(`${result.id}: ${'message' in result ? result.message : "it doesn't pass its checks"}`)
        }
        after = reply.after ?? undefined
      } while (after)
      toast(changed === 1 ? 'Replaced it in 1 entry' : `Replaced it in ${changed.toLocaleString()} entries`)
    } catch (error) {
      refused.push(errorMessage(error))
    }
    setProgress('')
    setFailed(refused)
    setReloads((count) => count + 1)
  }

  const actions = updates && (
    <button
      type='button'
      className='sorlo-button sorlo-button--primary'
      disabled={!text || text === replace}
      aria-busy={!!progress || undefined}
      onClick={replaceAll}
    >
      <Replace /> {progress || 'Replace'}
    </button>
  )

  return (
    <>
      <PageHeader title='Search' />
      <Panel label='Search' actions={actions}>
        <div className='cms-filters'>
          <Form schema={schema} values={values} onValuesChange={change} />
          <p className='cms-muted' role='status'>
            {found &&
              (found.pagination.total === 0
                ? 'No entries'
                : `${found.pagination.total.toLocaleString()} ${found.pagination.total === 1 ? 'entry' : 'entries'}`)}
          </p>
        </div>
      </Panel>
      {error && <Notice tone='danger'>{error}</Notice>}
      {!!failed.length && <Notice tone='warning'>These weren't changed: {failed.join('; ')}</Notice>}
      {!text.trim() && (
        <EmptyState icon={<Search />}>
          Search, in the nav, finds text in every entry's draft, such as a product's name.
        </EmptyState>
      )}
      {!!text.trim() && !found && !error && <Loading />}
      {found?.data.length === 0 && <EmptyState icon={<Search />}>Nothing matches.</EmptyState>}
      {!!found?.data.length && (
        <>
          <div className='cms-table-wrap'>
            <table className='cms-table'>
              <thead>
                <tr>
                  <th>Title</th>
                  <th>Type</th>
                  <th>Status</th>
                  <th>Updated</th>
                </tr>
              </thead>
              <tbody>
                {found.data.map((entry) => {
                  const type = types.get(entry.type)
                  return (
                    <tr key={entry.id}>
                      <td>
                        <a href={`#/entries/${entry.id}`}>{type ? titleOf(type, entry) : entry.id}</a>
                      </td>
                      <td>{type?.label ?? entry.type}</td>
                      <td>
                        <StatusBadge status={entry.status} />
                      </td>
                      <td>{shortDate(entry.updatedAt)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <Pages pagination={found.pagination} onPage={setPage} />
        </>
      )}
    </>
  )
}
