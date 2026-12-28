import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { supabase } from '@/lib/supabaseClient'
import { Card } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { Spinner } from '@/components/ui/Spinner'
import type { Client, Dog, Route, ScheduleEntry } from '@/types/database'
import { comparePickups, compareDropoffs } from '@/lib/routeOrder'

// stay: the boarding booking this hike is part of, if any.
type EntryWithDog = ScheduleEntry & { dog: Dog & { client: Client }; stay: ScheduleEntry | null }

export function RouteRun() {
  const { routeId } = useParams<{ routeId: string }>()
  const navigate = useNavigate()
  const [route, setRoute] = useState<Route | null>(null)
  const [entries, setEntries] = useState<EntryWithDog[] | null>(null)
  const [starting, setStarting] = useState(false)
  const [clockingOut, setClockingOut] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function load() {
    const [{ data: routeData }, { data: entryData }] = await Promise.all([
      supabase.from('routes').select('*').eq('id', routeId).single(),
      supabase
        .from('schedule_entries')
        .select('*, dog:dogs(*, client:clients(*))')
        .or(`pickup_route_id.eq.${routeId},dropoff_route_id.eq.${routeId}`),
    ])
    const rows = (entryData as Omit<EntryWithDog, 'stay'>[] | null) ?? []

    // Stays are looked up by id rather than embedded: a self-referencing
    // embed can come back as a list, which flagged every dog as boarding.
    const stayIds = [...new Set(rows.map((e) => e.boarding_entry_id).filter((id): id is string => !!id))]
    const stays = new Map<string, ScheduleEntry>()
    if (stayIds.length > 0) {
      const { data: stayData } = await supabase.from('schedule_entries').select('*').in('id', stayIds)
      for (const s of (stayData as ScheduleEntry[] | null) ?? []) stays.set(s.id, s)
    }

    setRoute(routeData)
    setEntries(
      rows.map((e) => {
        const stay = e.boarding_entry_id ? stays.get(e.boarding_entry_id) : undefined
        // Only a live booking that covers this day counts as boarding.
        const active =
          !!stay &&
          stay.type === 'boarding' &&
          !stay.cancelled &&
          e.check_in_date >= stay.check_in_date &&
          e.check_in_date <= stay.check_out_date
        return { ...e, stay: active ? stay : null }
      })
    )
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeId])

  // Opening the route, or coming back to the app with it open, jumps to the
  // last dog checked in. Logging a dog doesn't, so the page never moves
  // under someone who's in the middle of using it.
  const lastLoggedRef = useRef<HTMLDivElement>(null)
  const jumpedRef = useRef(false)
  const loaded = route !== null && entries !== null

  useEffect(() => {
    if (!loaded || jumpedRef.current) return
    jumpedRef.current = true
    lastLoggedRef.current?.scrollIntoView({ block: 'start' })
  }, [loaded])

  useEffect(() => {
    function handleVisibility() {
      if (document.visibilityState === 'visible') lastLoggedRef.current?.scrollIntoView({ block: 'start' })
    }
    document.addEventListener('visibilitychange', handleVisibility)
    return () => document.removeEventListener('visibilitychange', handleVisibility)
  }, [])

  async function handleClockIn() {
    setStarting(true)
    setError(null)
    const { error } = await supabase.rpc('start_route', { p_route_id: routeId! })
    if (error) setError(error.message)
    await load()
    setStarting(false)
  }

  async function handleClockOut() {
    setClockingOut(true)
    setError(null)
    const { error } = await supabase.rpc('clock_out', { p_route_id: routeId! })
    setClockingOut(false)
    if (error) setError(error.message)
    await load()
  }

  if (!route || entries === null) {
    return (
      <div className="flex justify-center py-10">
        <Spinner className="h-8 w-8" />
      </div>
    )
  }

  const pickups = entries
    .filter((e) => e.pickup_route_id === routeId)
    .sort(comparePickups)
  const dropoffs = entries
    .filter((e) => e.dropoff_route_id === routeId)
    .sort(compareDropoffs)

  // A stop is one owner: all their dogs, picked up and dropped off, count
  // once for the day. Late cancels still count since the driver went there.
  // Jaime's house isn't a stop: it's where the shift starts and ends.
  const stopEntries = entries.filter((e) => !e.cancelled || e.late_cancel)
  const totalStops = new Set([
    ...stopEntries.filter((e) => e.pickup_route_id === routeId && !e.pickup_at_jaimes).map((e) => e.dog.client_id),
    ...stopEntries.filter((e) => e.dropoff_route_id === routeId && !e.dropoff_at_jaimes).map((e) => e.dog.client_id),
  ]).size

  const pendingDropoffs = dropoffs.filter(
    (e) => e.dropoff_status === 'pending' && !e.late_pickup_by_owner
  ).length
  const clockedOut = route.clocked_out_at !== null
  // Dogs can only be logged after clocking in and before the end of shift
  // report; clocking out comes last, once the report is in.
  const canLog = route.status === 'in_progress'
  const allDroppedOff = pendingDropoffs === 0
  // Only mid-route: before clocking in or after the report, start at the top.
  const lastLogged = canLog ? findLastLogged(pickups, dropoffs) : null

  return (
    <div>
      <button
        onClick={() => navigate('/today')}
        className="mb-4 text-sm font-semibold text-ocean-600 hover:underline"
      >
        ← Back to today
      </button>

      <h1 className="mb-4 font-display text-2xl font-extrabold text-ocean-900">
        Route {route.route_number}
      </h1>

      <Card className="mb-6 bg-ocean-50">
        <p className="font-display text-xl font-bold text-ocean-900">
          🚏 {totalStops} stop{totalStops === 1 ? '' : 's'} today
        </p>
        {(route.clocked_in_at || route.clocked_out_at) && (
          <p className="mt-1 text-sm text-ocean-700/70">
            {route.clocked_in_at && `Clocked in ${formatTime(route.clocked_in_at)}`}
            {route.clocked_in_at && route.clocked_out_at && ' · '}
            {route.clocked_out_at && `Clocked out ${formatTime(route.clocked_out_at)}`}
          </p>
        )}
      </Card>

      {error && <p className="mb-4 text-sm font-semibold text-red-600">{error}</p>}

      {route.status === 'pending' && (
        <div className="mb-6">
          <p className="mb-3 text-center font-semibold text-sun-800">
            ⚠️ You are NOT clocked in yet. Look over your route below, then clock in to start.
          </p>
          <button
            onClick={handleClockIn}
            disabled={starting}
            className="flex w-full flex-col items-center justify-center gap-2 rounded-3xl border-4 border-sun-500 bg-sun-400 px-6 py-8 text-ocean-900 shadow-lg shadow-sun-900/20 transition-transform hover:bg-sun-300 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {starting ? (
              <Spinner className="h-14 w-14 border-ocean-900/30 border-t-ocean-900" />
            ) : (
              <>
                <ClockIcon className="h-16 w-16" />
                <span className="font-display text-5xl font-black tracking-wide">CLOCK IN</span>
                <span className="font-display text-lg font-semibold">☀️ Let's start the day!</span>
              </>
            )}
          </button>
        </div>
      )}

      {/* The route is viewable before clocking in so employees can check it
          ahead of time; logging only unlocks once they clock in. */}
      <Section title="🚗 Pick Up">
        {pickups.map((entry) => (
          // The scroll margin keeps the card clear of the sticky nav bar.
          <div key={entry.id} ref={lastLogged === `pickup-${entry.id}` ? lastLoggedRef : undefined} className="scroll-mt-16">
            <PickupCard entry={entry} canLog={canLog} onLogged={load} />
          </div>
        ))}
        {pickups.length === 0 && <EmptyRow text="No pickups on this route." />}
      </Section>

      <Section title="🏞️ Farm">
        <FarmTimes route={route} readOnly={route.status === 'pending'} onLogged={load} />
      </Section>

      <Section title="🏠 Drop Off">
        {dropoffs.map((entry) => (
          // The scroll margin keeps the card clear of the sticky nav bar.
          <div key={entry.id} ref={lastLogged === `dropoff-${entry.id}` ? lastLoggedRef : undefined} className="scroll-mt-16">
            <DropoffCard entry={entry} canLog={canLog} onLogged={load} />
          </div>
        ))}
        {dropoffs.length === 0 && <EmptyRow text="No dropoffs on this route." />}
      </Section>

      {canLog && (
        <Card className="mt-6 flex flex-wrap items-center justify-between gap-3 bg-sun-50">
          <p className="text-ocean-800">
            {allDroppedOff
              ? 'All dogs dropped off — fill out your end of shift report.'
              : `${pendingDropoffs} drop-off${pendingDropoffs === 1 ? '' : 's'} left before your end of shift report.`}
          </p>
          <Button disabled={!allDroppedOff} onClick={() => navigate(`/end-of-shift/${routeId}`)}>
            End of Shift Report
          </Button>
        </Card>
      )}

      {/* Routes from before clock-in existed have nothing to clock out of. */}
      {route.status === 'completed' && route.clocked_in_at && !clockedOut && (
        <Card className="mt-6 flex flex-wrap items-center justify-between gap-3 bg-sun-50">
          <p className="text-ocean-800">Report sent — last step is to clock out.</p>
          <Button disabled={clockingOut} onClick={handleClockOut}>
            {clockingOut ? <Spinner className="h-5 w-5 border-white/40 border-t-white" /> : 'Route finished! Clock out!'}
          </Button>
        </Card>
      )}

      {clockedOut && (
        <Card className="mt-6 flex flex-col items-center gap-3 bg-ocean-50 py-8 text-center">
          <PawPrint className="h-14 w-14 text-ocean-500" />
          <p className="font-display text-3xl font-extrabold text-ocean-900">You're Awesome!</p>
          <Button onClick={() => navigate('/today')}>Back to Today</Button>
        </Card>
      )}
    </div>
  )
}

// The card for the most recent pickup or dropoff logged on this route. A dog
// can have both cards, so the key says which one.
function findLastLogged(pickups: EntryWithDog[], dropoffs: EntryWithDog[]) {
  const logged = [
    ...pickups
      .filter((e) => e.pickup_status === 'picked_up')
      .map((e) => ({ key: `pickup-${e.id}`, at: e.actual_pickup_at })),
    ...dropoffs
      .filter((e) => e.dropoff_status === 'dropped_off')
      .map((e) => ({ key: `dropoff-${e.id}`, at: e.actual_dropoff_at })),
  ]
  let last: { key: string; time: number } | null = null
  for (const { key, at } of logged) {
    if (!at) continue
    const time = new Date(at).getTime()
    if (!last || time >= last.time) last = { key, time }
  }
  return last?.key ?? null
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mb-6">
      <h2 className="mb-3 font-display text-lg font-bold text-ocean-800">{title}</h2>
      <div className="flex flex-col gap-3">{children}</div>
    </div>
  )
}

function PawPrint({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" fill="currentColor" aria-hidden="true" className={className}>
      <ellipse cx="14" cy="26" rx="6.5" ry="8.5" transform="rotate(-20 14 26)" />
      <ellipse cx="25" cy="13" rx="6.5" ry="9" transform="rotate(-8 25 13)" />
      <ellipse cx="39" cy="13" rx="6.5" ry="9" transform="rotate(8 39 13)" />
      <ellipse cx="50" cy="26" rx="6.5" ry="8.5" transform="rotate(20 50 26)" />
      <path d="M32 30c-8 0-17 12-17 20 0 6 5 9 10 8 3-.5 5-2 7-2s4 1.5 7 2c5 1 10-2 10-8 0-8-9-20-17-20z" />
    </svg>
  )
}

function ClockIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true" className={className}>
      <circle cx="12" cy="12" r="9.5" />
      <path d="M12 6.5V12l3.5 2.5" />
    </svg>
  )
}

function EmptyRow({ text }: { text: string }) {
  return <p className="text-sm text-ocean-700/50">{text}</p>
}

function DogInfo({ dog, atJaimes }: { dog: Dog & { client: Client }; atJaimes: boolean }) {
  return (
    <div>
      <p className="font-display text-lg font-bold text-ocean-900">
        {dog.name}
        {dog.seating_position && (
          <span className="ml-2 text-sm font-normal text-ocean-700/60">
            seat: {dog.seating_position}
          </span>
        )}
      </p>
      <p className="text-sm text-ocean-700/70">{dog.client.main_name}</p>
      {atJaimes ? (
        <p className="text-sm font-semibold text-sun-700">🏡 At Jaime's house, not the owner's address</p>
      ) : (
        dog.client.address && <p className="text-sm text-ocean-700/70">{dog.client.address}</p>
      )}
      <Link to={`/dogs/${dog.client.id}`} className="text-sm font-semibold text-ocean-600 hover:underline">
        View dog info →
      </Link>
    </div>
  )
}

function BoardingBadge({ children }: { children: React.ReactNode }) {
  return <p className="mt-2 rounded-lg bg-ocean-50 px-3 py-2 text-sm text-ocean-800">🧳 {children}</p>
}

function formatDate(date: string) {
  return new Date(date + 'T00:00:00').toLocaleDateString('default', { weekday: 'short', month: 'short', day: 'numeric' })
}

function formatTime(iso: string) {
  return new Date(iso).toLocaleTimeString('default', { hour: 'numeric', minute: '2-digit' })
}

function FarmTimes({ route, readOnly, onLogged }: { route: Route; readOnly: boolean; onLogged: () => void }) {
  const [submitting, setSubmitting] = useState<'arrival' | 'departure' | null>(null)

  async function handleArrival() {
    setSubmitting('arrival')
    await supabase.rpc('log_farm_arrival', { p_route_id: route.id })
    setSubmitting(null)
    onLogged()
  }

  async function handleDeparture() {
    setSubmitting('departure')
    await supabase.rpc('log_farm_departure', { p_route_id: route.id })
    setSubmitting(null)
    onLogged()
  }

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="font-semibold text-ocean-900">Arrived at Farm</p>
        {route.arrived_at_farm_at ? (
          <span className="font-semibold text-green-600">{formatTime(route.arrived_at_farm_at)} ✅</span>
        ) : readOnly ? null : (
          <Button onClick={handleArrival} disabled={submitting === 'arrival'}>
            {submitting === 'arrival' ? <Spinner className="h-5 w-5 border-white/40 border-t-white" /> : 'Log Arrival'}
          </Button>
        )}
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-sand-200 pt-3">
        <p className="font-semibold text-ocean-900">Left Farm</p>
        {route.left_farm_at ? (
          <span className="font-semibold text-green-600">{formatTime(route.left_farm_at)} ✅</span>
        ) : readOnly ? null : (
          <Button onClick={handleDeparture} disabled={submitting === 'departure' || !route.arrived_at_farm_at}>
            {submitting === 'departure' ? <Spinner className="h-5 w-5 border-white/40 border-t-white" /> : 'Log Departure'}
          </Button>
        )}
      </div>
    </Card>
  )
}

function PickupCard({
  entry,
  canLog,
  onLogged,
}: {
  entry: EntryWithDog
  canLog: boolean
  onLogged: () => void
}) {
  const [note, setNote] = useState('')
  const [showNote, setShowNote] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [belongings, setBelongings] = useState('')
  const { stay } = entry
  const checkInDay = !!stay && entry.check_in_date === stay.check_in_date
  const done = entry.pickup_status === 'picked_up'
  const busy = submitting || cancelling

  async function handleLog() {
    setSubmitting(true)
    await supabase.rpc('log_pickup', {
      p_schedule_entry_id: entry.id,
      p_note: note || undefined,
      p_belongings: belongings || undefined,
    })
    setSubmitting(false)
    onLogged()
  }

  async function handleLateCancel() {
    if (!confirm(`Mark ${entry.dog.name} as a late cancel? This cancels today's hike since the dog wasn't there.`)) {
      return
    }
    setCancelling(true)
    await supabase.rpc('log_late_cancel', { p_schedule_entry_id: entry.id, p_note: note || undefined })
    setCancelling(false)
    onLogged()
  }

  return (
    <Card className={done ? 'border-green-300 bg-green-50' : ''}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <DogInfo dog={entry.dog} atJaimes={entry.pickup_at_jaimes} />
        {done ? (
          <span className="font-semibold text-green-600">Picked up ✅</span>
        ) : !canLog ? null : (
          <div className="flex flex-col items-end gap-2">
            <Button onClick={handleLog} disabled={busy}>
              {submitting ? <Spinner className="h-5 w-5 border-white/40 border-t-white" /> : 'Log Pickup'}
            </Button>
            <button
              onClick={handleLateCancel}
              disabled={busy}
              className="text-xs font-semibold text-ocean-700/60 hover:text-ocean-800 disabled:opacity-50"
            >
              {cancelling ? 'Cancelling…' : '🚫 Not there — late cancel'}
            </button>
          </div>
        )}
      </div>
      {stay && (
        <BoardingBadge>
          {checkInDay
            ? `Boarding starts today — after the hike, drop at Jaime's. Staying until ${formatDate(stay.check_out_date)}.`
            : `Boarding — staying at Jaime's until ${formatDate(stay.check_out_date)}.`}
        </BoardingBadge>
      )}
      {entry.dog.client.gate_code && !entry.pickup_at_jaimes && (
        <p className="mt-2 text-sm text-ocean-700/70">Gate code: {entry.dog.client.gate_code}</p>
      )}
      {checkInDay && !done && canLog && (
        <textarea
          value={belongings}
          onChange={(e) => setBelongings(e.target.value)}
          placeholder="Notes (include belongings): bed, toys, food, medication..."
          aria-label="Notes (include belongings)"
          className="mt-3 w-full rounded-xl border border-sand-300 px-3 py-2 text-sm"
        />
      )}
      {stay?.belongings_notes && (
        <p className="mt-2 text-sm text-ocean-800">
          <span className="font-semibold">Belongings: </span>
          {stay.belongings_notes}
        </p>
      )}
      {entry.dog.client.pickup_notes && (
        <p className="mt-1 text-sm text-ocean-700/70">Note: {entry.dog.client.pickup_notes}</p>
      )}
      {!done && canLog && (
        <NoteToggle showNote={showNote} setShowNote={setShowNote} note={note} setNote={setNote} />
      )}
    </Card>
  )
}

function DropoffCard({
  entry,
  canLog,
  onLogged,
}: {
  entry: EntryWithDog
  canLog: boolean
  onLogged: () => void
}) {
  const [note, setNote] = useState('')
  const [showNote, setShowNote] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const done = entry.dropoff_status === 'dropped_off'

  async function handleLog() {
    setSubmitting(true)
    await supabase.rpc('log_dropoff', { p_schedule_entry_id: entry.id, p_note: note || undefined })
    setSubmitting(false)
    onLogged()
  }

  return (
    <Card className={done ? 'border-green-300 bg-green-50' : ''}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <DogInfo dog={entry.dog} atJaimes={entry.dropoff_at_jaimes} />
        {entry.late_pickup_by_owner ? (
          <span className="rounded-full bg-sun-100 px-3 py-1 text-sm font-semibold text-sun-700">
            Owner picking up late
          </span>
        ) : done ? (
          <span className="font-semibold text-green-600">Dropped off ✅</span>
        ) : !canLog ? null : (
          <Button onClick={handleLog} disabled={submitting}>
            {submitting ? <Spinner className="h-5 w-5 border-white/40 border-t-white" /> : 'Log Dropoff'}
          </Button>
        )}
      </div>
      {entry.stay && (
        <BoardingBadge>
          {entry.dropoff_at_jaimes ? (
            'Boarding — back to Jaime\'s after the hike.'
          ) : (
            <>
              Boarding ends — going home today.
              {entry.stay.belongings_notes && (
                <span className="mt-1 block">
                  <span className="font-semibold">Send home: </span>
                  {entry.stay.belongings_notes}
                </span>
              )}
            </>
          )}
        </BoardingBadge>
      )}
      {entry.dog.client.dropoff_notes && (
        <p className="mt-2 text-sm text-ocean-700/70">Note: {entry.dog.client.dropoff_notes}</p>
      )}
      {!done && !entry.late_pickup_by_owner && canLog && (
        <NoteToggle showNote={showNote} setShowNote={setShowNote} note={note} setNote={setNote} />
      )}
    </Card>
  )
}

function NoteToggle({
  showNote,
  setShowNote,
  note,
  setNote,
}: {
  showNote: boolean
  setShowNote: (v: boolean) => void
  note: string
  setNote: (v: string) => void
}) {
  return (
    <div className="mt-2">
      {!showNote ? (
        <button
          onClick={() => setShowNote(true)}
          className="text-sm font-semibold text-ocean-700 hover:underline"
        >
          ⚠️ Report an issue
        </button>
      ) : (
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="What happened?"
          className="mt-1 w-full rounded-xl border border-sand-300 px-3 py-2 text-sm"
        />
      )}
    </div>
  )
}
