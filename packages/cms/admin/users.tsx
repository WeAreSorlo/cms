import {
  accountSchema,
  inviteSchema,
  invitingSchema,
  joinSchema,
  resetSchema,
  rolesField,
  setupSchema,
  signInSchema,
  userSchema,
} from '../src/schemas'
import { SorloError, cms, count, errorMessage, reportOf, shortDate } from './api'
import { CellText } from './entries'
import { NewToken } from './keys'
import {
  Badge,
  EmptyState,
  IconButton,
  Loading,
  Notice,
  PageHeader,
  Panel,
  RouteTabs,
  focusHeading,
  focusInvalid,
  useConfirm,
  useToast,
} from './ui'
import Form, { FieldSchema, FormHandle, ValidationReport } from '@sorlo/forms'
import type { Account, Invite, Person, Role, RoleRef, SignedIn } from '@sorlo/sdk'
import { CircleAlert, KeyRound, LogOut, Trash2, UserMinus, UserPlus, Users } from 'lucide-react'
import { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'

// People, how they sign in, and each person's own account

export type { Invite, Person, SignedIn }

// Such as 3 Nov, 14:02, or Never
const when = (iso: string | null) => (iso ? shortDate(iso) : 'Never')

// Someone's or an invite's roles, as badges, each opening its page
const RoleBadges = ({ roles }: { roles: Array<RoleRef> }) =>
  roles.length ? (
    <span className='cms-badges'>
      {roles.map((role) => (
        <a key={role.id} href={`#/roles/${role.id}`}>
          <Badge>{role.name}</Badge>
        </a>
      ))}
    </span>
  ) : (
    <CellText text='' />
  )

// The site's roles, for the fields that give them, or a problem loading them
function useRoles() {
  const [roles, setRoles] = useState<Array<Role>>()
  const [problem, setProblem] = useState('')
  useEffect(() => {
    cms.roles
      .list()
      .then(setRoles)
      .catch((error) => setProblem(errorMessage(error)))
  }, [])
  return { roles, problem }
}

// Set by a reset link's page as it signs someone in, for their account page to say what changed
let resetDone = false

// What a page before signing in makes of its form's reply: nothing more to do, a report for the form, or a problem
type Outcome = void | { report: ValidationReport } | { problem: string }

// A page before signing in, as sign-in looks: the name, then a card with a core form and its one button, which Enter
// in a field presses, since core's form has no submit button. Once there's nothing left to send, its form goes and
// focus moves to its heading.
function AccessPage({
  title,
  intro,
  schema,
  action,
  working,
  failure,
  notice,
  after,
  onSend,
}: {
  title: string
  intro?: ReactNode
  schema?: Array<FieldSchema>
  action: string
  working: string
  // What it says when the server can't be reached, or fails
  failure: string
  notice?: ReactNode
  after?: ReactNode
  onSend: (values: Record<string, any>) => Promise<Outcome>
}) {
  const form = useRef<FormHandle>(null)
  // Around the form, for finding the fields that stop it
  const area = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const [values, setValues] = useState({})
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState('')
  useEffect(() => {
    document.title = `${title} · Sorlo`
  }, [title])

  // Focus starts on the heading, since the page that had it has gone, and goes back there once the form and its button
  // go
  const done = !schema
  useEffect(() => heading.current?.focus(), [done])

  // Moves focus to the first field to fix, once the form has shown its messages
  const showInvalid = () => focusInvalid(area.current)

  // The button stays enabled while it works, so it keeps focus, and a second press is ignored here instead
  const submit = async () => {
    if (sending || !schema) return
    if (!form.current?.validate().isValid) return showInvalid()
    setSending(true)
    setProblem('')
    try {
      const outcome = await onSend(values)
      if (outcome && 'report' in outcome) {
        form.current?.applyReport(outcome.report)
        showInvalid()
      } else if (outcome) setProblem(outcome.problem)
    } catch {
      setProblem(failure)
    } finally {
      setSending(false)
    }
  }

  return (
    <main
      className='cms-sign-in'
      onKeyDown={(event) => event.key === 'Enter' && event.target instanceof HTMLInputElement && submit()}
    >
      <p className='cms-sign-in__mark'>Sorlo</p>
      <div className='cms-sign-in__card' ref={area}>
        <h1 ref={heading} tabIndex={-1}>
          {title}
        </h1>
        {intro}
        {problem && <Notice tone='danger'>{problem}</Notice>}
        {notice}
        {schema && <Form ref={form} schema={schema} onValuesChange={setValues} />}
        {schema && (
          <button type='button' className='sorlo-button sorlo-button--primary' aria-busy={sending} onClick={submit}>
            {sending ? working : action}
          </button>
        )}
        {after}
      </div>
    </main>
  )
}

// A link under a card's button
const CardLink = ({ href, children }: { href: string; children: ReactNode }) => (
  <p className='cms-sign-in__links'>
    <a href={href}>{children}</a>
  </p>
)

// Sign in, with Forgot your password? under it
export function SignIn({ onSignIn }: { onSignIn: (user: SignedIn) => void }) {
  return (
    <AccessPage
      title='Sign in'
      schema={signInSchema}
      action='Sign in'
      working='Signing in…'
      failure="Couldn't sign in. Try again in a moment."
      after={<CardLink href='#/forgot'>Forgot your password?</CardLink>}
      onSend={async (values) => {
        try {
          return onSignIn(await cms.session.signIn(values as { email: string; password: string }))
        } catch (error) {
          const report = reportOf(error)
          if (report) return { report }
          if (error instanceof SorloError && error.status === 429) return { problem: error.message }
          throw error
        }
      }}
    />
  )
}

// The first account, while nobody has one, with the code the server printed as it started. The link it printed
// brings the code, so then the form asks only for the name, email and password. Once someone else has made it, sign-in
// takes over.
export function SetupPage({
  code,
  onSignIn,
  onClosed,
}: {
  code?: string
  onSignIn: (user: SignedIn) => void
  onClosed: () => void
}) {
  return (
    <AccessPage
      title='Make the first account'
      intro={<p>Nobody has an account here yet. You'll be the first, and can invite others from Users.</p>}
      schema={code ? userSchema : setupSchema}
      action='Make the account'
      working='Making it…'
      failure="Couldn't make the account. Try again in a moment."
      onSend={async (values) => {
        const account = (code ? { ...values, code } : values) as {
          name: string
          email: string
          password: string
          code: string
        }
        try {
          return onSignIn(await cms.session.makeFirst(account))
        } catch (error) {
          const report = reportOf(error)
          const field = report?.fields.code as { isValid?: boolean; messages: Array<string> } | undefined
          // The form has no code field when the link brought the code
          if (code && field?.isValid === false) return { problem: field.messages[0] }
          if (report) return { report }
          if (error instanceof SorloError && error.status === 409) return onClosed()
          throw error
        }
      }}
    />
  )
}

// Join with an invite's link, choosing a name and a password, then signed in
export function JoinPage({ token, onSignIn }: { token: string; onSignIn: (user: SignedIn) => void }) {
  return (
    <AccessPage
      title='Choose your name and password'
      intro={<p>You've been invited to edit this site's content. You'll sign in with the email you were invited at.</p>}
      schema={joinSchema}
      action='Join'
      working='Joining…'
      failure="Couldn't join. Try again in a moment."
      onSend={async (values) => {
        try {
          return onSignIn(
            await cms.session.join({ ...values, token } as { token: string; name: string; password: string }),
          )
        } catch (error) {
          const report = reportOf(error)
          if (report) return { report }
          if (error instanceof SorloError && (error.status === 404 || error.status === 409))
            return { problem: error.message }
          throw error
        }
      }}
    />
  )
}

// Ask for a reset link by email, which says the same whatever the address
export function ForgotPage() {
  const [sent, setSent] = useState<ReactNode>()
  return (
    <AccessPage
      title='Reset your password'
      intro={!sent && <p>We'll email you a link to choose a new password.</p>}
      schema={sent ? undefined : inviteSchema}
      action='Send a link'
      working='Sending…'
      failure="Couldn't send a link. Try again in a moment."
      notice={sent}
      after={<CardLink href='#/'>Back to sign in</CardLink>}
      onSend={async (values) => {
        try {
          const { message } = await cms.session.forgot(values as { email: string })
          return setSent(<Notice tone='success'>{message}</Notice>)
        } catch (error) {
          if (error instanceof SorloError && error.status === 404) {
            return setSent(
              <Notice tone='warning'>
                This site doesn't send email, so ask someone who can sign in to make you a reset link on their Users
                page.
              </Notice>,
            )
          }
          const report = reportOf(error)
          if (report) return { report }
          if (error instanceof SorloError && error.status === 429) return { problem: error.message }
          throw error
        }
      }}
    />
  )
}

// Choose a new password with a reset link, which signs you out everywhere and in here
export function ResetPage({ token, onSignIn }: { token: string; onSignIn: (user: SignedIn) => void }) {
  return (
    <AccessPage
      title='Choose a new password'
      schema={resetSchema}
      action='Save password'
      working='Saving…'
      failure="Couldn't save your password. Try again in a moment."
      after={<CardLink href='#/forgot'>Ask for a new link</CardLink>}
      onSend={async (values) => {
        try {
          const user = await cms.session.reset({ ...values, token } as { token: string; password: string })
          resetDone = true
          return onSignIn(user)
        } catch (error) {
          const report = reportOf(error)
          if (report) return { report }
          if (error instanceof SorloError && error.status === 404) return { problem: error.message }
          throw error
        }
      }}
    />
  )
}

// Everyone who can sign in, each opening on their page, then the invites waiting
export function UserList({ me }: { me: string }) {
  const [people, setPeople] = useState<Array<Person>>()
  const [invites, setInvites] = useState<Array<Invite>>()
  const [error, setError] = useState('')
  const toast = useToast()

  const load = useCallback(
    () =>
      Promise.all([cms.people.list(), cms.invites.list()])
        .then(([users, invites]) => {
          setPeople(users)
          setInvites(invites)
        })
        .catch((error) => setError(errorMessage(error))),
    [],
  )
  useEffect(() => void load(), [load])

  // Its row goes, so focus goes to the page's heading
  const deleteInvite = async (invite: Invite) => {
    try {
      await cms.invites.delete(invite.id)
      toast(`Deleted the invite for ${invite.email}`)
      focusHeading()
      await load()
    } catch (error) {
      setError(errorMessage(error))
    }
  }

  const invite = (
    <a className='sorlo-button sorlo-button--primary' href='#/users/invite'>
      <UserPlus /> Invite someone
    </a>
  )

  return (
    <>
      <PageHeader title='Users' />
      <Panel
        label='Users'
        actions={invite}
        footer={
          <a className='sorlo-button' href='#/users/removed'>
            Removed users
          </a>
        }
      />
      <p>Everyone here can sign in to the admin, and their roles say what they can do in it.</p>
      {error && <Notice tone='danger'>{error}</Notice>}
      {!people && !error && <Loading />}
      {people && <PeopleTable people={people} me={me} />}
      {!!invites?.length && (
        <>
          <h2>Invites</h2>
          <InvitesTable invites={invites} onDelete={deleteInvite} />
        </>
      )}
    </>
  )
}

// Everyone who can sign in, with you marked, each opening on their page, or yours on your account
export function PeopleTable({ people, me }: { people: Array<Person>; me: string }) {
  return (
    <div className='cms-table-wrap'>
      <table className='cms-table'>
        <thead>
          <tr>
            <th>Name</th>
            <th>Email</th>
            <th>Roles</th>
            <th>Last active</th>
            <th>Joined</th>
          </tr>
        </thead>
        <tbody>
          {people.map((person) => (
            <tr key={person.id}>
              <td>
                {person.id === me ? (
                  <span className='cms-badges'>
                    <a href='#/account'>{person.name}</a>
                    <Badge tone='accent'>You</Badge>
                  </span>
                ) : (
                  <a href={`#/users/${person.id}`}>{person.name}</a>
                )}
              </td>
              <td>{person.email}</td>
              <td>
                <RoleBadges roles={person.roles} />
              </td>
              <td>{when(person.lastActiveAt)}</td>
              <td>{shortDate(person.createdAt, false)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// The invites waiting, each with New link, which makes another on the invite page and stops this one, and Delete
export function InvitesTable({ invites, onDelete }: { invites: Array<Invite>; onDelete: (invite: Invite) => void }) {
  return (
    <div className='cms-table-wrap'>
      <table className='cms-table'>
        <thead>
          <tr>
            <th>Email</th>
            <th>Roles</th>
            <th>Invited by</th>
            <th>Expires</th>
            <th>
              <span className='cms-visually-hidden'>Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {invites.map((invite) => (
            <tr key={invite.id}>
              <td>
                {invite.email}
                {invite.restores && <div className='cms-muted'>Brings back {invite.restores.name}</div>}
              </td>
              <td>
                <RoleBadges roles={invite.roles} />
              </td>
              <td>
                <CellText text={invite.invitedBy?.name ?? ''} />
              </td>
              <td>
                {new Date(invite.expiresAt) <= new Date() ? (
                  <Badge tone='warning'>Expired</Badge>
                ) : (
                  shortDate(invite.expiresAt)
                )}
              </td>
              <td>
                <span className='cms-row-actions'>
                  <a
                    href={`#/users/invite?email=${encodeURIComponent(invite.email)}`}
                    aria-label={`New link for ${invite.email}`}
                  >
                    New link
                  </a>
                  <IconButton label={`Delete the invite for ${invite.email}`} onClick={() => onDelete(invite)}>
                    <Trash2 />
                  </IconButton>
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// Those removed, latest first, who can't sign in and whom an invite brings back
export function RemovedUsers() {
  const [people, setPeople] = useState<Array<Person>>()
  const [error, setError] = useState('')

  useEffect(() => {
    cms.people
      .list({ removed: true })
      .then(setPeople)
      .catch((error) => setError(errorMessage(error)))
  }, [])

  return (
    <>
      <PageHeader back={{ href: '#/users', label: 'Users' }} title='Removed users' />
      <p>
        They can't sign in, and what they made and saved keeps their name. Inviting someone's address again brings their
        account back.
      </p>
      {error && <Notice tone='danger'>{error}</Notice>}
      {!people && !error && <Loading />}
      {people?.length === 0 && <EmptyState icon={<Users />}>Nobody has been removed.</EmptyState>}
      {!!people?.length && (
        <div className='cms-table-wrap'>
          <table className='cms-table'>
            <thead>
              <tr>
                <th>Name</th>
                <th>Email</th>
                <th>Removed</th>
              </tr>
            </thead>
            <tbody>
              {people.map((person) => (
                <tr key={person.id}>
                  <td>
                    <a href={`#/users/${person.id}`}>{person.name}</a>
                  </td>
                  <td>{person.email}</td>
                  <td>{removedText(person)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}

// Such as 3 Nov, 14:02 by Sam
const removedText = (person: Person) =>
  `${shortDate(person.removedAt!)}${person.removedBy ? ` by ${person.removedBy.name}` : ''}`

// Invite someone by their email: a link to pass on, shown this once, which the site emails them too where it can. An
// address that someone removed had brings them back, which the page says before the invite's made.
export function InvitePage({ query, mail }: { query: string; mail: boolean }) {
  const form = useRef<FormHandle>(null)
  // Around the form, for finding the field that stops it
  const area = useRef<HTMLDivElement>(null)
  const [shown, setShown] = useState(() => ({ email: new URLSearchParams(query).get('email') ?? '', roles: [] }))
  const [values, setValues] = useState<Record<string, any>>(shown)
  const { roles, problem: unloaded } = useRoles()
  const [removed, setRemoved] = useState<Array<Person>>([])
  const [invite, setInvite] = useState<Invite>()
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  // Starts the form again, for the next invite
  const [round, setRound] = useState(0)

  useEffect(() => {
    cms.people
      .list({ removed: true })
      .then(setRemoved)
      .catch(() => {})
  }, [])
  const restores = removed.find((person) => person.email === String(values.email ?? '').toLowerCase())
  // Whom accepting brings back: the invite's, once it's made, or before that, whoever removed had the address typed
  const bringsBack = invite
    ? invite.restores && { email: invite.email, ...invite.restores }
    : restores && { email: restores.email, name: restores.name, removedAt: restores.removedAt! }

  // The button stays enabled while it works, so it keeps focus, and a second press is ignored here instead
  const send = async () => {
    if (busy) return
    setProblem('')
    if (!form.current?.validate().isValid) return setProblem(await focusInvalid(area.current, 'sent'))
    setBusy(true)
    try {
      setInvite(await cms.invites.create(values as { email: string; roles: Array<string> }))
    } catch (error) {
      const report = reportOf(error)
      if (!report) return setProblem(errorMessage(error))
      form.current.applyReport(report)
      setProblem(await focusInvalid(area.current, 'sent'))
    } finally {
      setBusy(false)
    }
  }

  const again = () => {
    setInvite(undefined)
    setShown({ email: '', roles: [] })
    setValues({ email: '', roles: [] })
    setRound(round + 1)
  }

  const lasts = 'It works once, for 7 days.'
  return (
    <div>
      <PageHeader back={{ href: '#/users', label: 'Users' }} title='Invite someone' />
      {invite ? (
        <>
          <NewToken name={invite.email} token={invite.link!} noun='link' />
          {invite.emailed ? (
            <Notice tone='success'>
              Emailed the link to {invite.email} too. It works once, until {shortDate(invite.expiresAt)}.
            </Notice>
          ) : (
            <Notice tone={mail ? 'warning' : 'info'}>
              {mail ? 'The email may not have gone, so send them the link yourself.' : 'Send them the link yourself.'}{' '}
              It works once, until {shortDate(invite.expiresAt)}.
            </Notice>
          )}
        </>
      ) : (
        <>
          <p>
            {mail
              ? `We'll email them a link to choose their name and password, and show it here to copy too. ${lasts}`
              : `You'll get a link to send them, to choose their name and password. ${lasts}`}
          </p>
          {unloaded && <Notice tone='danger'>{unloaded}</Notice>}
          {!roles && !unloaded && <Loading />}
          {roles && (
            <div ref={area}>
              <Form key={round} ref={form} schema={invitingSchema(roles)} values={shown} onValuesChange={setValues} />
            </div>
          )}
        </>
      )}
      {bringsBack && (
        <Notice>
          {bringsBack.email} belonged to {bringsBack.name}, removed on {shortDate(bringsBack.removedAt, false)}.
          Accepting brings back that account, with what it made and its chats.
        </Notice>
      )}

      <Panel
        label='About this invite'
        problem={problem}
        actions={
          invite ? (
            <button type='button' className='sorlo-button' onClick={again}>
              <UserPlus /> Invite someone else
            </button>
          ) : (
            <button type='button' className='sorlo-button sorlo-button--primary' aria-busy={busy} onClick={send}>
              {busy ? 'Inviting…' : 'Invite'}
            </button>
          )
        }
      />
    </div>
  )
}

// Someone's page: their details, a reset link to pass on and Remove, or once they're removed, Invite again
export function UserPage({ id, me, mcp }: { id: string; me: string; mcp: boolean }) {
  const [person, setPerson] = useState<Person>()
  const [error, setError] = useState('')
  const [reset, setReset] = useState<{ link: string; expiresAt: string }>()
  const [problem, setProblem] = useState('')
  // The action under way, such as remove
  const [busy, setBusy] = useState<string>()
  const confirm = useConfirm()
  const toast = useToast()

  useEffect(() => {
    cms.people
      .get(id)
      .then(setPerson)
      .catch((error) => setError(errorMessage(error)))
  }, [id])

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

  const makeLink = () =>
    act('reset', async () => {
      setReset(await cms.people.reset(id))
    })

  // It asks before anything starts, saying what a removal does, with the keys they made and the invites they sent from
  // the lists the admin already reads
  const remove = async () => {
    if (!person) return
    let keys: Array<{ name: string }> = []
    let invites: Array<Invite> = []
    // Without them, the question says less
    try {
      const [keyList, inviteList] = await Promise.all([cms.keys.list(), cms.invites.list()])
      keys = keyList.filter((key) => key.createdBy?.id === person.id)
      invites = inviteList.filter((invite) => invite.invitedBy?.id === person.id)
    } catch {}
    const waiting = invites.length
      ? ` ${invites.length === 1 ? "The invite they sent that's still waiting is" : `The ${invites.length} invites they sent that are still waiting are`} deleted.`
      : ''
    const sure = await confirm({
      title: `Remove ${person.name}?`,
      body: (
        <>
          <p>
            They're signed out everywhere, and their password{mcp ? ' and MCP tokens stop' : ' stops'} working.
            {waiting} What they made and saved keeps their name.
          </p>
          {keys.length > 0 && (
            <p>
              {keys.length === 1 ? 'This API key they made keeps' : 'These API keys they made keep'} working, so revoke
              any they shouldn't keep: {keys.map((key) => key.name).join(', ')}.
            </p>
          )}
        </>
      ),
      action: `Remove ${person.name}`,
      danger: true,
    })
    if (!sure) return
    act('remove', async () => {
      await cms.people.remove(id)
      toast(`Removed ${person.name}`)
      location.hash = '#/users'
    })
  }

  if (error) return <Notice tone='danger'>{error}</Notice>
  if (!person) return <Loading />

  const removed = !!person.removedAt
  return (
    <div>
      <PageHeader
        back={removed ? { href: '#/users/removed', label: 'Removed users' } : { href: '#/users', label: 'Users' }}
        title={person.name}
        meta={removed && <Badge>Removed</Badge>}
      />
      {person.id === me && (
        <Notice>
          This is you. Change your name, email and password on <a href='#/account'>your account page</a>.
        </Notice>
      )}
      {reset && (
        <>
          <NewToken name={person.name} token={reset.link} noun='link' />
          <Notice>
            It works once, until {shortDate(reset.expiresAt)}. Using it signs {person.name} out everywhere, so pass it
            only to them.
          </Notice>
        </>
      )}
      <dl className='cms-pairs'>
        <div>
          <dt>Email</dt>
          <dd>{person.email}</dd>
        </div>
        <div>
          <dt>Joined</dt>
          <dd>
            {shortDate(person.createdAt, false)}
            {person.invitedBy && `, invited by ${person.invitedBy.name}`}
          </dd>
        </div>
        <div>
          <dt>Last active</dt>
          <dd>{when(person.lastActiveAt)}</dd>
        </div>
        {removed && (
          <div>
            <dt>Removed</dt>
            <dd>{removedText(person)}</dd>
          </div>
        )}
      </dl>
      {removed && <p>They can't sign in. Inviting their address again brings their account back.</p>}
      {!removed && <PersonRoles person={person} onSaved={setPerson} />}

      {person.id !== me && (
        <PersonPanel person={person} busy={busy} problem={problem} onReset={makeLink} onRemove={remove} />
      )}
    </div>
  )
}

// Someone's roles, which Save roles replaces, within what you can do yourself, as the server checks
function PersonRoles({ person, onSaved }: { person: Person; onSaved: (person: Person) => void }) {
  const { roles, problem: unloaded } = useRoles()
  const form = useRef<FormHandle>(null)
  // Around the form, for finding the field that stops it
  const area = useRef<HTMLDivElement>(null)
  const [shown] = useState(() => ({ roles: person.roles.map((role) => role.id) }))
  const [values, setValues] = useState<Record<string, any>>(shown)
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const toast = useToast()

  // The button stays enabled while it works, so it keeps focus, and a second press is ignored here instead
  const save = async () => {
    if (busy) return
    setProblem('')
    if (!form.current?.validate().isValid) return setProblem(await focusInvalid(area.current))
    setBusy(true)
    try {
      onSaved(await cms.people.setRoles(person.id, values.roles))
      toast(`Saved ${person.name}'s roles`)
    } catch (error) {
      const report = reportOf(error)
      if (!report) return setProblem(errorMessage(error))
      form.current.applyReport(report)
      setProblem(await focusInvalid(area.current))
    } finally {
      setBusy(false)
    }
  }

  if (unloaded) return <Notice tone='danger'>{unloaded}</Notice>
  if (!roles) return <Loading />
  return (
    <section>
      <div ref={area}>
        <Form ref={form} schema={[rolesField(roles)]} values={shown} onValuesChange={setValues} />
      </div>
      <div className='actions'>
        <button type='button' className='sorlo-button' aria-busy={busy} onClick={save}>
          {busy ? 'Saving…' : 'Save roles'}
        </button>
        {problem && (
          <p className='cms-problem' role='alert'>
            <CircleAlert /> {problem}
          </p>
        )}
      </div>
    </section>
  )
}

// Someone else's panel: Make a reset link, and Remove in its footer, or once they're removed, Invite again
export function PersonPanel({
  person,
  busy,
  problem,
  onReset,
  onRemove,
}: {
  person: Person
  busy?: string
  problem?: string
  onReset: () => void
  onRemove: () => void
}) {
  return (
    <Panel
      label={`About ${person.name}`}
      problem={problem}
      actions={
        person.removedAt ? (
          <a className='sorlo-button' href={`#/users/invite?email=${encodeURIComponent(person.email)}`}>
            <UserPlus /> Invite again
          </a>
        ) : (
          <button type='button' className='sorlo-button' aria-busy={busy === 'reset'} onClick={onReset}>
            <KeyRound /> {busy === 'reset' ? 'Making a link…' : 'Make a reset link'}
          </button>
        )
      }
      footer={
        !person.removedAt && (
          <button type='button' className='sorlo-button sorlo-button--danger' onClick={onRemove}>
            <UserMinus /> Remove
          </button>
        )
      }
    />
  )
}

// Your own name, email and password, and the other browsers you're signed in on
export function AccountPage({ onUser, mcp }: { onUser: (user: SignedIn) => void; mcp: boolean }) {
  const form = useRef<FormHandle>(null)
  // Around the form, for finding the fields that stop a save
  const area = useRef<HTMLDivElement>(null)
  const [account, setAccount] = useState<Account>()
  const [shown, setShown] = useState<Record<string, any>>()
  const [values, setValues] = useState<Record<string, any>>({})
  // Starts the form again after each save, emptying its passwords
  const [round, setRound] = useState(0)
  const [error, setError] = useState('')
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState<string>()
  const toast = useToast()
  // Taken once, so going back to the page doesn't say it again
  const [reset] = useState(() => {
    const was = resetDone
    resetDone = false
    return was
  })

  const show = (loaded: Account) => {
    setAccount(loaded)
    setShown({ name: loaded.name, email: loaded.email })
    setValues({ name: loaded.name, email: loaded.email })
  }
  useEffect(() => {
    cms.account
      .get()
      .then(show)
      .catch((error) => setError(errorMessage(error)))
  }, [])

  // Your current password shows once the email differs from yours, so the schema follows the email you have
  const schema = useMemo(() => account && accountSchema(account.email), [account?.email])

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

  const save = () =>
    act('save', async () => {
      if (!form.current?.validate().isValid) return setProblem(await focusInvalid(area.current))
      try {
        const saved = await cms.account.update(values)
        show(saved)
        setRound((round) => round + 1)
        onUser({ id: saved.id, email: saved.email, name: saved.name })
        toast(values.newPassword ? 'Saved, and signed you out everywhere else' : 'Saved')
      } catch (error) {
        const report = reportOf(error)
        if (!report) throw error
        form.current.applyReport(report)
        setProblem(await focusInvalid(area.current))
      }
    })

  const signOutOthers = () =>
    act('others', async () => {
      await cms.account.signOutElsewhere()
      setAccount((account) => account && { ...account, otherSessions: 0 })
      toast('Signed out everywhere else')
    })

  return (
    <div>
      <PageHeader title={mcp ? 'Your account: profile' : 'Your account'} />
      {mcp && <AccountTabs current='profile' />}
      {reset && (
        <Notice tone='success'>
          Your password has changed, and every other session has ended.
          {mcp && (
            <>
              {' '}
              Your <a href='#/account/tokens'>MCP tokens</a> still work, so if someone else may have used your account,
              revoke any you don't recognise.
            </>
          )}
        </Notice>
      )}
      {error && <Notice tone='danger'>{error}</Notice>}
      {!account && !error && <Loading />}
      {account && schema && (
        <>
          <div ref={area}>
            <Form key={round} ref={form} schema={schema} values={shown} onValuesChange={setValues} />
          </div>
          <AccountPanel account={account} busy={busy} problem={problem} onSave={save} onSignOut={signOutOthers} />
        </>
      )}
    </div>
  )
}

// Your account's two pages, Profile and, where /mcp is on, MCP tokens, each naming itself in the heading, as the inbox
// does, so the document's title says which is open
export const AccountTabs = ({ current }: { current: 'profile' | 'tokens' }) => (
  <RouteTabs
    label='Your account'
    current={current}
    tabs={[
      { key: 'profile', href: '#/account', label: 'Profile' },
      { key: 'tokens', href: '#/account/tokens', label: 'MCP tokens' },
    ]}
  />
)

// Your account's panel: Save, then the other browsers you're signed in on, with Sign out everywhere else
export function AccountPanel({
  account,
  busy,
  problem,
  onSave,
  onSignOut,
}: {
  account: Account
  busy?: string
  problem?: string
  onSave: () => void
  onSignOut: () => void
}) {
  return (
    <Panel
      label='Your account'
      problem={problem}
      actions={
        <button
          type='button'
          className='sorlo-button sorlo-button--primary'
          aria-busy={busy === 'save'}
          onClick={onSave}
        >
          {busy === 'save' ? 'Saving…' : 'Save'}
        </button>
      }
    >
      <section>
        <h2>Sessions</h2>
        <p>
          {account.otherSessions
            ? `You're also signed in on ${count(account.otherSessions, 'other browser', 'other browsers')}.`
            : "You aren't signed in anywhere else."}
        </p>
        <button type='button' className='sorlo-button' aria-busy={busy === 'others'} onClick={onSignOut}>
          <LogOut /> Sign out everywhere else
        </button>
      </section>
      <section>
        <h2>Joined</h2>
        <p>{shortDate(account.createdAt, false)}</p>
      </section>
    </Panel>
  )
}
