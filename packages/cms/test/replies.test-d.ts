import { toAutomation, toRun } from '../src/automations'
import { listVersions, readVersion } from '../src/entries'
import { toAdminForm, toAdminSubmission } from '../src/forms'
import { toToken } from '../src/mcp'
import { toAdminMedia } from '../src/media'
import { toAdminEntry, toEntry } from '../src/query'
import type {
  Automation,
  AutomationRun,
  EditedEntry,
  Entry,
  Media,
  PersonalToken,
  ReceivedSubmission,
  SorloForm,
  Version,
  VersionValues,
} from '@sorlo/sdk'
import type { JSONParsed } from 'hono/utils/types'
import { expectTypeOf, test } from 'vitest'

// Compile-time checks that what the server replies, once it's JSON, is what the SDK says it is, so the two can't drift
// apart. Each reply is the record as the SDK types it, with the fields only some callers get.
type Sent<F extends (...args: any) => any> = JSONParsed<Awaited<ReturnType<F>>>

test('entries, versions, media and forms reply as the SDK types them', () => {
  expectTypeOf<Omit<Sent<typeof toEntry>, 'values' | 'publishedAt'>>().toExtend<Omit<Entry, 'values' | 'publishedAt'>>()
  // Values are each type's own, which the pulled types check
  expectTypeOf<Omit<Sent<typeof toAdminEntry>, 'values'>>().toExtend<Omit<EditedEntry, 'values'>>()
  expectTypeOf<Sent<typeof listVersions>>().toExtend<Array<Version>>()
  expectTypeOf<Sent<typeof readVersion>>().toExtend<VersionValues>()
  expectTypeOf<Sent<typeof toAdminMedia>>().toExtend<Media>()
  expectTypeOf<Sent<typeof toAdminForm>>().toExtend<SorloForm>()
  expectTypeOf<Sent<typeof toAdminSubmission>>().toExtend<ReceivedSubmission>()
})

test('automations, their runs and personal tokens reply as the SDK types them', () => {
  expectTypeOf<Sent<typeof toAutomation>>().toExtend<Automation>()
  expectTypeOf<Sent<typeof toRun>>().toExtend<AutomationRun>()
  expectTypeOf<Sent<typeof toToken>>().toExtend<PersonalToken>()
})
