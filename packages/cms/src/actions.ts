import type { MailOptions } from '.'
import { Database } from './db'
import { escapeHtml } from './embed'
import { isEmpty, showValue } from './fields'
import { events } from './schemas'
import type { ContentType } from './types'
import type { FieldSchema } from '@sorlo/forms'
import { Kysely, Selectable } from 'kysely'
import { createHmac, randomBytes } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { once } from 'node:events'
import http from 'node:http'
import https from 'node:https'
import { BlockList, isIP } from 'node:net'

// What automations' actions do, each with its settings from its layout in schemas.ts

export type EventRow = Selectable<Database['events']>

// What a run gets besides its settings and the event
export interface ActionContext {
  db: Kysely<Database>
  types: Map<string, ContentType>
  automation: { name: string }
  mail?: MailOptions
  // Whether a webhook may connect to an address
  reaches: (address: string) => boolean
}

// A failed try, with what came back, such as a webhook's reply
export class ActionFailed extends Error {
  constructor(
    message: string,
    readonly response: string | null = null,
  ) {
    super(message)
  }
}

interface Action {
  // Fills in settings before they're checked and saved
  prepare?: (settings: Record<string, any>) => Record<string, any>
  // Problems with settings that core's checks don't see
  check?: (settings: Record<string, any>) => Array<string>
  // Resolves what came back, for the runs log, or throws why it failed, to be tried again
  run: (settings: Record<string, any>, event: EventRow, context: ActionContext) => Promise<string | null>
}

// What came back, as text short enough for the log
const logged = (value: unknown) => {
  if (value === undefined) return null
  try {
    return (typeof value === 'string' ? value : JSON.stringify(value)).slice(0, 2000)
  } catch {
    return String(value).slice(0, 2000)
  }
}

type Row = [label: string, value: string]

// Each top-level field with a value, as its label and its value as text
const fieldRows = (fields: Array<FieldSchema>, values: Record<string, any>): Array<Row> =>
  fields
    .filter((field) => field.type !== 'content' && !isEmpty(values[field.name]))
    .map((field) => [field.label ?? field.name, showValue(field, values[field.name])])

// What an event is about, as a title and rows of labels and values, with the fields of the submission's form version
// or of the entry's type
async function summary(event: EventRow, { db, types }: ActionContext) {
  const { entry, media, form, submission } = event.data
  if (submission) {
    const version = await db
      .selectFrom('form_versions')
      .select('fields')
      .where('form_id', '=', form.id)
      .where('number', '=', submission.version)
      .executeTakeFirst()
    const title = `New submission: ${form.label}${submission.spam ? ' (spam)' : ''}`
    return { title, rows: fieldRows(version?.fields ?? [], submission.values) }
  }
  if (entry) {
    const type = types.get(entry.type)
    const [name] = fieldRows(type?.fields.filter((field) => field.name === type.titleField) ?? [], entry.values)
    const title = `${type?.singular ?? type?.label ?? entry.type} ${event.name.split('.')[1]}${name ? `: ${name[1]}` : ''}`
    return { title, rows: fieldRows(type?.fields ?? [], entry.values) }
  }
  const title = `${events.find((known) => known.value === event.name)?.label}: ${media.name}`
  const rows: Array<Row> = [
    ['Type', media.mime],
    ['Alt text', media.alt],
    ['Caption', media.caption],
    ['URL', media.url],
  ]
  return { title, rows: rows.filter(([, value]) => value) }
}

// A Standard Webhooks secret is whsec_ and then 24 to 64 bytes in base64
const isSecret = (secret: unknown) => typeof secret === 'string' && /^whsec_[A-Za-z0-9+/]{32,86}={0,2}$/.test(secret)

// A header's name is an HTTP token, and its value has no control characters, which would end the header
const isHeaderName = (name: string) => /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)
const isHeaderValue = (value: string) => !/[\0-\x08\x0a-\x1f\x7f]/.test(value)

export const actions: Record<string, Action> = {
  email: {
    run: async (settings, event, context) => {
      const { mail, automation } = context
      if (!mail) throw new ActionFailed('Set mail in sorlo.config.ts to send email.')

      const { title, rows } = await summary(event, context)
      const footer = `Sent by the automation ${automation.name}.`
      const text = [title, '', ...rows.map(([label, value]) => `${label}: ${value}`), '', footer].join('\n')
      const html = [
        `<h1>${escapeHtml(title)}</h1>`,
        '<table>',
        ...rows.map(
          ([label, value]) =>
            `<tr><th align="left" valign="top">${escapeHtml(label)}</th><td style="white-space: pre-wrap">${escapeHtml(value)}</td></tr>`,
        ),
        '</table>',
        `<p>${escapeHtml(footer)}</p>`,
      ].join('\n')

      const to = String(settings.to).split(/[ ,]+/).filter(Boolean)
      // On one line, since a title can come from an entry's values and a line break would start another header
      const subject = String(settings.subject || title).replace(/\s+/g, ' ')
      return logged(await mail.send({ from: mail.from, to, subject, text, html }))
    },
  },

  webhook: {
    // A new webhook gets a secret of its own, for its receiver to check its requests with
    prepare: (settings) =>
      settings.secret ? settings : { ...settings, secret: `whsec_${randomBytes(24).toString('base64')}` },

    check: (settings) => [
      ...(isSecret(settings.secret) ? [] : ['The signing secret must be whsec_ and then 24 to 64 bytes in base64.']),
      ...(settings.headers ?? []).flatMap(({ name, value }: { name: string; value: string }) => [
        ...(isHeaderName(name) ? [] : [`"${name}" can't be a header's name.`]),
        ...(isHeaderValue(value) ? [] : [`The ${name} header's value has a character a header can't hold.`]),
      ]),
    ],

    // Posts the event, signed the Standard Webhooks way: the event's ID, which retries keep, so a receiver can drop the
    // ones it already has, a timestamp, and an HMAC of both with the body
    run: async (settings, event, { reaches }) => {
      const body = JSON.stringify({ id: event.id, event: event.name, createdAt: event.created_at, data: event.data })
      const timestamp = String(Math.floor(Date.now() / 1000))
      const signature = createHmac('sha256', Buffer.from(settings.secret.slice('whsec_'.length), 'base64'))
        .update(`${event.id}.${timestamp}.${body}`)
        .digest('base64')
      const custom = (settings.headers ?? []).map(({ name, value }: { name: string; value: string }) => [
        name.toLowerCase(),
        value,
      ])
      const headers = {
        'user-agent': 'Sorlo',
        ...Object.fromEntries(custom),
        'content-type': 'application/json',
        'webhook-id': event.id,
        'webhook-timestamp': timestamp,
        'webhook-signature': `v1,${signature}`,
      }

      const { status, text } = await post(new URL(settings.url), headers, body, settings.timeout, reaches)
      const response = text ? `${status}\n${text}` : String(status)
      if (status < 200 || status >= 300) throw new ActionFailed(`The webhook replied ${status}.`, response)
      return response
    },
  },
}

// Loopback, private, link-local (cloud metadata services among them), shared, reserved and multicast addresses
const internal = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const) {
  internal.addSubnet(network, prefix, 'ipv4')
}
// The unspecified address and loopback, IPv4 inside IPv6 for NAT64, unique local, link-local and multicast. BlockList
// checks an IPv6 address mapped from IPv4, such as ::ffff:127.0.0.1, by the IPv4 rules, and an IPv4 address by IPv6
// rules for ::ffff:0:0/96, so a rule for that network would block every IPv4 address.
for (const [network, prefix] of [
  ['::', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  internal.addSubnet(network, prefix, 'ipv6')
}

const family = (address: string) => (isIP(address) === 4 ? 'ipv4' : 'ipv6')

// The addresses and networks a setting in sorlo.config.ts lists, such as 10.0.0.0/8 or 127.0.0.1, as a BlockList,
// refusing any entry that's neither, with the entries that hold every IPv4 address. BlockList checks IPv4 addresses as
// ::ffff:<address> too, so an IPv6 network as wide as ::ffff:0:0/96 holds every one of them, as 0.0.0.0/0 does.
export function networkList(setting: string, networks: Array<string>, example: string) {
  const list = new BlockList()
  const wide: Array<{ network: string; version: number }> = []
  for (const network of networks) {
    const [address, prefix, ...rest] = network.split('/')
    const version = isIP(address)
    const valid = version && !rest.length && (prefix === undefined || /^\d{1,3}$/.test(prefix))
    if (!valid || Number(prefix ?? 0) > (version === 4 ? 32 : 128)) {
      throw new Error(
        `${setting} in sorlo.config.ts has ${network}, which isn't an address or a network such as ${example}.`,
      )
    }
    const entry = new BlockList()
    for (const blocks of [list, entry]) {
      if (prefix === undefined) blocks.addAddress(address, family(address))
      else blocks.addSubnet(address, Number(prefix), family(address))
    }
    if (entry.check('0.0.0.0', 'ipv4') && entry.check('255.255.255.255', 'ipv4')) wide.push({ network, version })
  }
  return { list, wide }
}

// Whether a webhook may connect to an address: any public one, and the internal ones in webhooks.allowNetworks, such
// as 10.0.0.0/8 or 127.0.0.1
export function webhookNetworks(allowNetworks: Array<string> = []) {
  const { list: allowed, wide } = networkList('webhooks.allowNetworks', allowNetworks, '10.0.0.0/8')
  // An IPv6 network that holds every IPv4 address, internal ones too, is more than it looks
  const ipv6 = wide.find(({ version }) => version === 6)
  if (ipv6) {
    throw new Error(
      `webhooks.allowNetworks in sorlo.config.ts has ${ipv6.network}, which holds every IPv4 address. Write IPv4 networks as such, as in 10.0.0.0/8.`,
    )
  }
  return (address: string) => allowed.check(address, family(address)) || !internal.check(address, family(address))
}

// The address a URL's host resolves to, when a request from the CMS may connect to it, which the request then connects
// to, so the name can't resolve somewhere else in between
async function addressOf(
  url: URL,
  signal: AbortSignal,
  timedOut: () => Error,
  reaches: (address: string) => boolean,
  refused: (where: string) => Error,
) {
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1')
  const address = isIP(host)
    ? host
    : await Promise.race([
        lookup(host).then((found) => found.address),
        once(signal, 'abort').then(() => Promise.reject(timedOut())),
      ])
  if (!reaches(address)) throw refused(address === host ? address : `${host}, at ${address},`)
  return { host, address, secure: url.protocol === 'https:' }
}

const timeoutOf = (seconds: number) => ({
  signal: AbortSignal.timeout(seconds * 1000),
  timedOut: () => new ActionFailed(`No reply within ${seconds} second${seconds === 1 ? '' : 's'}.`),
})

// Posts to a URL whose address the webhook may reach, reading up to 2000 characters of the reply. It connects to the
// address it checked, and follows no redirects.
async function post(
  url: URL,
  headers: Record<string, string>,
  body: string,
  seconds: number,
  reaches: (address: string) => boolean,
) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ActionFailed('A webhook URL starts with http:// or https://.')
  }

  const { signal, timedOut } = timeoutOf(seconds)
  const { host, address, secure } = await addressOf(
    url,
    signal,
    timedOut,
    reaches,
    (where) =>
      new ActionFailed(
        `${where} is on a network webhooks can't reach, unless webhooks.allowNetworks in sorlo.config.ts allows it.`,
      ),
  )

  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const request = (secure ? https : http).request(
      {
        host: address,
        port: url.port || (secure ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: 'POST',
        // The certificate is checked against the URL's name
        servername: secure && !isIP(host) ? host : undefined,
        headers: { ...headers, host: url.host, 'content-length': String(Buffer.byteLength(body)) },
        signal,
      },
      (response) => {
        let text = ''
        response.setEncoding('utf8')
        response.on('data', (chunk: string) => (text = (text + chunk).slice(0, 2000)))
        response.on('end', () => resolve({ status: response.statusCode!, text }))
        response.on('error', (error) => reject(signal.aborted ? timedOut() : error))
      },
    )
    request.on('error', (error) => reject(signal.aborted ? timedOut() : error))
    request.end(body)
  })
}

// A file at a URL whose address the CMS may reach, as webhooks may, up to maxBytes, following up to three redirects,
// each checked as the first, such as to fetch an image into the media library. Why it couldn't be fetched throws.
export async function download(
  url: URL,
  { reaches, maxBytes, seconds = 30 }: { reaches: (address: string) => boolean; maxBytes: number; seconds?: number },
): Promise<{ bytes: Buffer; url: URL }> {
  const { signal, timedOut } = timeoutOf(seconds)
  for (let hops = 0; ; hops++) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new ActionFailed('The URL must start with http:// or https://.')
    }
    const { host, address, secure } = await addressOf(
      url,
      signal,
      timedOut,
      reaches,
      (where) =>
        new ActionFailed(
          `${where} is on a network the CMS can't reach, unless webhooks.allowNetworks in sorlo.config.ts allows it.`,
        ),
    )
    const reply = await new Promise<{ status: number; location?: string; bytes?: Buffer }>((resolve, reject) => {
      const request = (secure ? https : http).request(
        {
          host: address,
          port: url.port || (secure ? 443 : 80),
          path: `${url.pathname}${url.search}`,
          method: 'GET',
          servername: secure && !isIP(host) ? host : undefined,
          headers: { host: url.host, accept: '*/*' },
          signal,
        },
        (response) => {
          const status = response.statusCode!
          if (status >= 300 && status < 400 && response.headers.location) {
            response.resume()
            return resolve({ status, location: response.headers.location })
          }
          if (Number(response.headers['content-length']) > maxBytes) {
            response.destroy()
            return reject(new ActionFailed('The file is larger than the media library takes.'))
          }
          const chunks: Array<Buffer> = []
          let size = 0
          response.on('data', (chunk: Buffer) => {
            size += chunk.length
            if (size > maxBytes) {
              response.destroy()
              reject(new ActionFailed('The file is larger than the media library takes.'))
            } else chunks.push(chunk)
          })
          response.on('end', () => resolve({ status, bytes: Buffer.concat(chunks) }))
          response.on('error', (error) => reject(signal.aborted ? timedOut() : error))
        },
      )
      request.on('error', (error) => reject(signal.aborted ? timedOut() : error))
      request.end()
    })
    if (reply.location) {
      if (hops >= 3) throw new ActionFailed('The URL redirects more than three times.')
      url = new URL(reply.location, url)
      continue
    }
    if (reply.status < 200 || reply.status >= 300) throw new ActionFailed(`The URL replied ${reply.status}.`)
    return { bytes: reply.bytes!, url }
  }
}
