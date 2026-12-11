import type { Inside } from './access'
import { type AnyTypes, createClient } from '@sorlo/sdk'
import type { Hono } from 'hono'

// The SDK, as the CMS's own code uses it, for entries of any type
export type Cms = ReturnType<typeof createClient<false, AnyTypes>>

// The SDK sending its requests to the app in this process, acting as inside's principal. origin is the address it's
// reached at, which files' URLs start from.
export const inProcess = (app: Pick<Hono<any>, 'request'>, inside: Inside, origin = 'http://localhost'): Cms =>
  createClient<false, AnyTypes>({
    url: origin,
    fetch: async (input, init) => app.request(input, init, { sorlo: inside }),
  })
