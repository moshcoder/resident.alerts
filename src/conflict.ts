/**
 * Conflict & unrest: armed conflict, political violence and protest worldwide,
 * read from the nichedb.dev `conflict` collection (UCDP and GDELT).
 *
 * Two feeds, one reader. UCDP (Uppsala Conflict Data Program, CC BY 4.0) is
 * hand-coded and lethal, with best/low/high death counts, but is published
 * monthly about three weeks after the month ends, so its events are weeks old
 * by the time they arrive. GDELT (free with citation) is the last day of
 * reported assaults, fights, mass violence and protests, each with its news
 * link. The first is the record; the second is the news. Both are reports, not
 * confirmed, and the credit each licence asks for travels with the source.
 *
 * Not ACLED, whose terms forbid this use. Cyber attacks are not here either:
 * they belong on ThreatCrush.
 */
import { getJson, valid, type Incident, type Source } from './sources.js'

export const NICHEDB = (typeof process !== 'undefined' && process.env?.NICHEDB_URL) || 'https://nichedb.dev'
const DAY = 86_400_000
/** UCDP lags about five weeks, so a month of window keeps a fresh release's events visible. */
const WINDOW_DAYS = 35
/** nichedb gathers these nightly, so "new to us" can be a day old; a push is still worth sending. */
export const CONFLICT_FRESH_MS = 36 * 3600_000

type Item = { id?: number; external_id?: string; title?: string; url?: string | null; published_at?: string; data?: Record<string, any> }

const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

/** 1 routine (a protest), 2 notable (an assault, a fight, a death), 3 serious (ten or more dead, mass violence). */
export function severityOf(data: Record<string, any>): 1 | 2 | 3 {
  const best = n(data.fatalities?.best)
  if (best !== null) return best >= 10 ? 3 : best >= 1 ? 2 : 1
  const root = n(data.cameo_root)
  if (root === 20) return 3
  if (root === 18 || root === 19 || data.type === 'riot') return 2
  return 1
}

/** One nichedb conflict item as an incident, or null without a usable place and date. */
export function toConflictIncident(source: { id: string; homepage: string }, it: Item): Incident | null {
  const d = it.data ?? {}
  const lat = n(d.lat)
  const lon = n(d.lon)
  if (lat === null || lon === null || !valid(lat, lon) || !it.external_id) return null
  // The event's own day for UCDP, the moment GDELT first saw it.
  const at = d.provider === 'gdelt' ? Date.parse(s(d.detected_at)) : Date.parse(s(it.published_at))
  if (!Number.isFinite(at)) return null
  const label = s(d.type_label) || 'Conflict event'
  const best = n(d.fatalities?.best)
  const killed = best ? `${best} killed` : ''
  const actors = Array.isArray(d.actors) ? d.actors.filter(Boolean).join(' vs ') : ''
  // GDELT names a place "City, Region, Country" already; UCDP gives the parts apart.
  const place = s(d.place)
  const country = s(d.country)
  const where = place && country && place.includes(country) ? place : [place, s(d.admin1), country].filter((x, i, a) => x && a.indexOf(x) === i).join(', ')
  return {
    id: `${source.id}:${String(it.external_id).replace(/^(ucdp|gdelt):/, '')}`,
    source: source.id,
    kind: 'conflict',
    severity: severityOf(d),
    title: [label, killed].filter(Boolean).join(': '),
    detail: [actors, d.number_of_sources ? `${d.number_of_sources} sources` : ''].filter(Boolean).join(' · ').slice(0, 300),
    address: where.slice(0, 200),
    area: s(d.country) || 'Worldwide',
    lat: Math.round(lat * 1e6) / 1e6,
    lon: Math.round(lon * 1e6) / 1e6,
    at,
    url: s(d.source_url) || s(it.url) || source.homepage,
  }
}

type Spec = { id: string; name: string; nichedbSource: string; homepage: string; attribution: string }

function conflictSource(spec: Spec): Source {
  // After the first read, ask only for what nichedb changed since the last one.
  let since: number | null = null
  const src: Source = {
    id: spec.id,
    name: spec.name,
    area: 'Worldwide',
    center: [20, 10],
    km: 20000,
    kinds: ['conflict'],
    everyMs: 30 * 60_000,
    homepage: spec.homepage,
    attribution: spec.attribution,
    async read(f) {
      const started = Date.now()
      const from = new Date(started - WINDOW_DAYS * DAY).toISOString()
      const out: Incident[] = []
      let before: number | undefined
      for (let page = 0; page < 30; page++) {
        const q = new URLSearchParams({ collection: 'conflict', source: spec.nichedbSource, limit: '200', from })
        if (since !== null) q.set('since', new Date(since).toISOString())
        if (before) q.set('before', String(before))
        const doc = await getJson(f, `${NICHEDB}/api/v1/items?${q}`)
        const items: Item[] = doc?.items ?? []
        for (const it of items) {
          const i = toConflictIncident(src, it)
          if (i) out.push(i)
        }
        if (items.length < 200) break
        before = items[items.length - 1]?.id
        if (!before) break
      }
      // A minute of overlap: an item written while this read ran is read again, not missed.
      since = started - 60_000
      return out
    },
  }
  return src
}

export const UCDP: Source = conflictSource({
  id: 'ucdp',
  name: 'UCDP organized violence (monthly, weeks behind)',
  nichedbSource: 'ucdp-candidate',
  homepage: 'https://ucdp.uu.se/',
  attribution: 'UCDP (Uppsala Conflict Data Program), CC BY 4.0',
})

export const GDELT_CONFLICT: Source = conflictSource({
  id: 'gdelt-conflict',
  name: 'GDELT violence and unrest in the news (daily)',
  nichedbSource: 'gdelt-conflict',
  homepage: 'https://www.gdeltproject.org/',
  attribution: 'GDELT Project',
})

export const CONFLICT_SOURCES = [GDELT_CONFLICT, UCDP]
export const CONFLICT_ATTRIBUTION = 'Conflict & unrest: UCDP (CC BY 4.0) and the GDELT Project. Reports, not confirmed; places are approximate.'
