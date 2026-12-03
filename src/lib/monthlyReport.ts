import type { AfterHoursTransport, Client, Dog, ScheduleEntry } from '@/types/database'
import { datesBySitter, type SitterDays } from '@/lib/sitters'

export type DogWithClient = Dog & { client: Client | null }
export type StayWithTransports = ScheduleEntry & { transports: AfterHoursTransport[]; sitterDays?: SitterDays }

export const REASON_LABELS: Record<string, string> = {
  vet: 'Vet',
  grooming: 'Grooming',
  vacation: 'Vacation',
  injury: 'Injury',
  rain: 'Rain',
  heat: 'Heat',
  admin: 'Admin',
  boarding: 'Boarding',
  other: 'Other',
}

export interface DogStay {
  id: string
  checkIn: string
  checkOut: string
  /** Nights of the stay that fall in the report month (the date each night starts). */
  nights: string[]
  /** Nights in the report month spent off site with a sitter instead of at the house, by sitter. */
  sitterNights: [string, string[]][]
  afterHours: { kind: 'pickup' | 'dropoff'; date: string; time: string }[]
}

export interface DogMonthReport {
  dog: DogWithClient
  /** Billable hike dates, including late cancels. */
  hikes: string[]
  /** Late-cancelled hikes, which are billed as hikes (also in `hikes`). */
  lateCancels: string[]
  adds: string[]
  cancellations: { date: string; reason: string; late: boolean }[]
  stays: DogStay[]
  cancelledStays: { checkIn: string; checkOut: string }[]
}

export interface ClientMonthReport {
  clientId: string
  clientName: string
  dogs: DogMonthReport[]
  /** Extra things to bill for (grooming, leashes, ...), in date order. */
  billingNotes: { date: string; note: string }[]
}

export interface MonthBillingNote {
  client_id: string
  date: string
  note: string
  client: { main_name: string } | null
}

export function monthBounds(month: string) {
  const [y, m] = month.split('-').map(Number)
  const last = new Date(y, m, 0).getDate()
  return { start: `${month}-01`, end: `${month}-${String(last).padStart(2, '0')}` }
}

export function addDays(dateStr: string, days: number) {
  const d = new Date(dateStr + 'T00:00:00')
  d.setDate(d.getDate() + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function dayOfWeek(dateStr: string) {
  return new Date(dateStr + 'T00:00:00').getDay()
}

function dayNumber(dateStr: string) {
  return String(Number(dateStr.slice(8, 10)))
}

function monthName(dateStr: string) {
  return new Date(dateStr + 'T00:00:00').toLocaleDateString('en-US', { month: 'long' })
}

/** "October 2" */
export function formatDay(dateStr: string) {
  return `${monthName(dateStr)} ${dayNumber(dateStr)}`
}

/** "October 2, 4, 5, November 1" — the month name only where it changes. */
export function formatDayList(dates: string[]) {
  let lastMonth = ''
  return [...dates]
    .sort()
    .map((d) => {
      const m = d.slice(0, 7)
      const day = dayNumber(d)
      if (m === lastMonth) return day
      lastMonth = m
      return `${monthName(d)} ${day}`
    })
    .join(', ')
}

export function formatTimeOfDay(time: string) {
  const [h, m] = time.split(':').map(Number)
  const suffix = h >= 12 ? 'PM' : 'AM'
  const hour12 = h % 12 === 0 ? 12 : h % 12
  return `${hour12}:${String(m).padStart(2, '0')} ${suffix}`
}

export function buildMonthlyReport(
  month: string,
  dogs: DogWithClient[],
  hikes: ScheduleEntry[],
  stays: StayWithTransports[],
  patternByDog: Map<string, Set<number>>,
  billingNotes: MonthBillingNote[] = []
): ClientMonthReport[] {
  const { start, end } = monthBounds(month)
  const byDog = new Map<string, DogMonthReport>()
  const reportFor = (dog: DogWithClient) => {
    let r = byDog.get(dog.id)
    if (!r) {
      r = { dog, hikes: [], lateCancels: [], adds: [], cancellations: [], stays: [], cancelledStays: [] }
      byDog.set(dog.id, r)
    }
    return r
  }
  const dogById = new Map(dogs.map((d) => [d.id, d]))

  // A hike is part of a boarding stay if the stay built it, or — for stays
  // booked before hikes were linked to stays — if it falls within the stay's
  // dates. The exception is check-in day with an after-hours pickup: the dog
  // only arrives that evening, so a hike earlier that day is a regular one.
  const activeStays = stays.filter((s) => !s.cancelled)
  const isBoardingHike = (e: ScheduleEntry) =>
    !!e.boarding_entry_id ||
    activeStays.some(
      (s) =>
        s.dog_id === e.dog_id &&
        e.check_in_date >= s.check_in_date &&
        e.check_in_date <= s.check_out_date &&
        !(e.check_in_date === s.check_in_date && s.after_hours_pickup)
    )

  for (const e of hikes) {
    const dog = dogById.get(e.dog_id)
    if (!dog || e.check_in_date < start || e.check_in_date > end) continue
    const r = reportFor(dog)
    if (e.cancelled) {
      // A regular hike replaced by a boarding stay isn't a real cancellation.
      if (e.cancel_reason !== 'boarding') {
        r.cancellations.push({
          date: e.check_in_date,
          reason: REASON_LABELS[e.cancel_reason ?? 'other'],
          late: e.late_cancel,
        })
        // A late cancel is billed as a hike -- unless it was during a boarding
        // stay, whose hikes are included in the boarding.
        if (e.late_cancel && !isBoardingHike(e)) {
          r.hikes.push(e.check_in_date)
          r.lateCancels.push(e.check_in_date)
        }
      }
      continue
    }
    // A hike during a boarding stay is included in the boarding, so it isn't
    // billed (or listed) as a separate hike or add.
    if (isBoardingHike(e)) continue
    r.hikes.push(e.check_in_date)
    if (!patternByDog.get(e.dog_id)?.has(dayOfWeek(e.check_in_date))) {
      r.adds.push(e.check_in_date)
    }
  }

  for (const s of stays) {
    const dog = dogById.get(s.dog_id)
    if (!dog || s.check_in_date > end || s.check_out_date < start) continue
    const r = reportFor(dog)
    if (s.cancelled) {
      r.cancelledStays.push({ checkIn: s.check_in_date, checkOut: s.check_out_date })
      continue
    }
    const nights: string[] = []
    for (let d = s.check_in_date; d < s.check_out_date; d = addDays(d, 1)) {
      if (d >= start && d <= end) nights.push(d)
    }
    const afterHours = (s.transports ?? [])
      .filter((t) => t.date >= start && t.date <= end)
      .map((t) => ({ kind: t.kind, date: t.date, time: t.time }))
      .sort((a, b) => a.date.localeCompare(b.date))
    const sitterNights = datesBySitter(s.sitterDays ?? {}, nights)
    r.stays.push({ id: s.id, checkIn: s.check_in_date, checkOut: s.check_out_date, nights, sitterNights, afterHours })
  }

  const byClient = new Map<string, ClientMonthReport>()
  const clientReport = (clientId: string, clientName: string | undefined) => {
    let c = byClient.get(clientId)
    if (!c) {
      c = { clientId, clientName: clientName ?? 'Unknown client', dogs: [], billingNotes: [] }
      byClient.set(clientId, c)
    }
    return c
  }
  for (const r of byDog.values()) {
    r.hikes.sort()
    r.lateCancels.sort()
    r.adds.sort()
    r.cancellations.sort((a, b) => a.date.localeCompare(b.date))
    r.stays.sort((a, b) => a.checkIn.localeCompare(b.checkIn))
    clientReport(r.dog.client_id, r.dog.client?.main_name).dogs.push(r)
  }
  for (const n of billingNotes) {
    if (n.date < start || n.date > end) continue
    clientReport(n.client_id, n.client?.main_name).billingNotes.push({ date: n.date, note: n.note })
  }
  const clients = [...byClient.values()]
  for (const c of clients) {
    c.dogs.sort((a, b) => a.dog.name.localeCompare(b.dog.name))
    c.billingNotes.sort((a, b) => a.date.localeCompare(b.date))
  }
  return clients.sort((a, b) => a.clientName.localeCompare(b.clientName))
}

/** The plain-text paragraph for one dog, e.g. "Mosley: October 2, 4. Cancelled October 9 due to Vet." */
export function dogReportLines(r: DogMonthReport): string[] {
  const lines: string[] = []
  lines.push(
    r.hikes.length > 0
      ? `${r.dog.name}: ${formatDayList(r.hikes)} (${r.hikes.length} hike${r.hikes.length === 1 ? '' : 's'}` +
          (r.lateCancels.length > 0
            ? `, including ${r.lateCancels.length} late cancel${r.lateCancels.length === 1 ? '' : 's'}).`
            : ').')
      : `${r.dog.name}: No hikes this month.`
  )
  if (r.adds.length > 0) {
    lines.push(`Added outside the regular schedule: ${formatDayList(r.adds)}.`)
  }
  for (const c of r.cancellations) {
    const billed = c.late && r.lateCancels.includes(c.date)
    lines.push(
      `Cancelled ${formatDay(c.date)} due to ${c.reason}${
        billed ? ' (late cancel, billed as a hike)' : c.late ? ' (late cancel)' : ''
      }.`
    )
  }
  for (const s of r.stays) {
    const nightCount = s.nights.length
    lines.push(
      `Boarded ${formatDay(s.checkIn)} – ${formatDay(s.checkOut)}: ` +
        (nightCount > 0
          ? `${nightCount} overnight${nightCount === 1 ? '' : 's'} this month (nights of ${formatDayList(s.nights)}).`
          : 'no overnights this month.')
    )
    for (const [sitter, nights] of s.sitterNights) {
      lines.push(
        `  Off site with ${sitter}: ${nights.length} night${nights.length === 1 ? '' : 's'} (${formatDayList(nights)}).`
      )
    }
    for (const t of s.afterHours) {
      lines.push(`  After-hours ${t.kind} ${formatDay(t.date)} at ${formatTimeOfDay(t.time)}.`)
    }
  }
  for (const s of r.cancelledStays) {
    lines.push(`Boarding ${formatDay(s.checkIn)} – ${formatDay(s.checkOut)} was cancelled.`)
  }
  return lines
}

/** "December 3: Grooming – bath and nails" lines for a family's billing notes. */
export function billingNoteLines(c: ClientMonthReport): string[] {
  return c.billingNotes.map((n) => `${formatDay(n.date)}: ${n.note}`)
}
