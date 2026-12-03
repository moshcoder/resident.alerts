import { describe, expect, test } from 'bun:test'
import { CONFLICT_SOURCES, GDELT_CONFLICT, UCDP, severityOf, toConflictIncident } from '../src/conflict.js'
import { cleanKinds } from '../src/db.js'
import { SOURCES } from '../src/cities.js'
import { KINDS } from '../src/sources.js'
import { FRESH_MS, fanOut, matchPlace } from '../src/worker.js'

const ucdpItem = {
  id: 10,
  external_id: 'ucdp:644785',
  published_at: '2026-10-06T12:00:00.000Z',
  url: 'https://ucdp.uu.se/onesided/484',
  data: {
    provider: 'ucdp',
    lat: 34.66,
    lon: 70.2,
    country: 'Afghanistan',
    admin1: 'Laghman province',
    place: 'Mihtarlam town',
    type: 'one-sided',
    type_label: 'One-sided violence',
    actors: ['Government of Afghanistan', 'Civilians'],
    fatalities: { best: 12, low: 10, high: 20 },
    number_of_sources: 2,
    source_url: 'https://ucdp.uu.se/onesided/484',
  },
}

const gdeltItem = {
  id: 11,
  external_id: 'gdelt:1336181730',
  published_at: '2026-12-03T05:15:00.000Z',
  url: 'https://example.org/story',
  data: {
    provider: 'gdelt',
    lat: 23.7231,
    lon: 90.4086,
    country: 'Bangladesh',
    admin1: 'Dhaka',
    place: 'Dhaka, Dhaka, Bangladesh',
    type: 'assault',
    type_label: 'Physical assault',
    cameo_root: 18,
    actors: ['BANGLADESH'],
    fatalities: null,
    number_of_sources: 2,
    detected_at: '2026-12-03T05:15:00.000Z',
    source_url: 'https://example.org/story',
  },
}

describe('conflict incidents', () => {
  test('a UCDP event keeps its day, its dead and its link', () => {
    const i = toConflictIncident(UCDP, ucdpItem)!
    expect(i).toMatchObject({ id: 'ucdp:644785', source: 'ucdp', kind: 'conflict', severity: 3, area: 'Afghanistan', lat: 34.66, lon: 70.2 })
    expect(i.title).toBe('One-sided violence: 12 killed')
    expect(i.detail).toContain('Government of Afghanistan vs Civilians')
    expect(i.address).toBe('Mihtarlam town, Laghman province, Afghanistan')
    expect(new Date(i.at).toISOString()).toBe('2026-10-06T12:00:00.000Z')
    expect(i.url).toBe('https://ucdp.uu.se/onesided/484')
  })
  test('a GDELT event is dated when GDELT saw it and links to the news story', () => {
    const i = toConflictIncident(GDELT_CONFLICT, gdeltItem)!
    expect(i.id).toBe('gdelt-conflict:1336181730')
    expect(i.severity).toBe(2)
    expect(i.title).toBe('Physical assault')
    expect(i.address).toBe('Dhaka, Dhaka, Bangladesh')
    expect(new Date(i.at).toISOString()).toBe('2026-12-03T05:15:00.000Z')
    expect(i.url).toBe('https://example.org/story')
  })
  test('no point, no incident', () => {
    expect(toConflictIncident(UCDP, { ...ucdpItem, data: { ...ucdpItem.data, lat: null } })).toBeNull()
    expect(toConflictIncident(UCDP, { ...ucdpItem, external_id: undefined })).toBeNull()
  })
  test('severity: mass violence and ten dead are serious, protests routine', () => {
    expect(severityOf({ fatalities: { best: 0 } })).toBe(1)
    expect(severityOf({ fatalities: { best: 3 } })).toBe(2)
    expect(severityOf({ cameo_root: 20 })).toBe(3)
    expect(severityOf({ cameo_root: 14, type: 'demonstration' })).toBe(1)
    expect(severityOf({ cameo_root: 14, type: 'riot' })).toBe(2)
  })
})

describe('the sources', () => {
  test('both feeds are registered, carry their licence credit and cover the world', () => {
    expect(CONFLICT_SOURCES.map((s) => s.id)).toEqual(['gdelt-conflict', 'ucdp'])
    for (const s of CONFLICT_SOURCES) {
      expect(SOURCES).toContain(s)
      expect(s.kinds).toEqual(['conflict'])
      expect(s.attribution).toBeTruthy()
    }
    expect(UCDP.attribution).toContain('CC BY 4.0')
    expect(GDELT_CONFLICT.attribution).toContain('GDELT')
  })
  test('reads the nichedb conflict collection, then only what changed since', async () => {
    const urls: string[] = []
    const f = (async (u: string) => {
      urls.push(u)
      return new Response(JSON.stringify({ count: 1, items: [gdeltItem] }), { headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const first = await GDELT_CONFLICT.read(f)
    expect(first).toHaveLength(1)
    expect(urls[0]).toContain('collection=conflict')
    expect(urls[0]).toContain('source=gdelt-conflict')
    expect(urls[0]).not.toContain('since=')
    await GDELT_CONFLICT.read(f)
    expect(urls[1]).toContain('since=')
  })
})

describe('alerts', () => {
  const device = { places: [{ name: 'Dhaka', lat: 23.8, lon: 90.4, km: 20 }], kinds: ['conflict'] as any, min_severity: 1 as const }
  test('conflict is an opt-in kind: an empty choice does not turn it on', () => {
    expect(KINDS).toContain('conflict')
    expect(cleanKinds([])).not.toContain('conflict')
    expect(cleanKinds(['conflict'])).toEqual(['conflict'])
  })
  test('a place matches by distance and kind like any other source', () => {
    const i = toConflictIncident(GDELT_CONFLICT, gdeltItem)!
    expect(matchPlace(device, i)?.name).toBe('Dhaka')
    expect(matchPlace({ ...device, kinds: ['police'] }, i)).toBeNull()
    expect(matchPlace({ ...device, places: [{ name: 'Far', lat: 40, lon: -100, km: 20 }] }, i)).toBeNull()
  })
  test('a nightly feed alerts for a day-old event; a 911 call that old does not', async () => {
    const sent: string[] = []
    const store = { devices: () => [{ id: 'd', ...device, follows: [] }], sentSince: () => 0, markSent: () => true }
    const pusher = { enabled: true, send: async (_d: unknown, m: { tag: string }) => (sent.push(m.tag), true) }
    const i = toConflictIncident(GDELT_CONFLICT, gdeltItem)!
    const now = i.at + 20 * 3600_000
    expect(now - i.at).toBeGreaterThan(FRESH_MS)
    expect(await fanOut({ store: store as any, pusher: pusher as any }, [i], now)).toBe(1)
    expect(await fanOut({ store: store as any, pusher: pusher as any }, [{ ...i, kind: 'police' }], now)).toBe(0)
  })
})
