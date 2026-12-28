import { useEffect, useRef, useState } from 'react'
import { supabase } from '@/lib/supabaseClient'
import { Select } from '@/components/ui/Field'
import { Spinner } from '@/components/ui/Spinner'
import { RouteBoard, type RouteField, type RouteStop } from '@/components/RouteBoard'
import type { Client, Dog, DogWeeklyPattern, TemplateRoute } from '@/types/database'
import { comparePickups, compareDropoffs } from '@/lib/routeOrder'
import { localTomorrow } from '@/lib/format'

type PatternWithDog = DogWeeklyPattern & { dog: Dog & { client: Client } }

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
// The template always has all three routes, keyed by number.
const ROUTES = [1, 2, 3].map((n) => ({ id: String(n), route_number: n }))

function sortFor(field: RouteField) {
  const compare = field === 'pickup' ? comparePickups : compareDropoffs
  // A dog without a saved place goes to the end, as when a day is set up.
  const ordered = (p: PatternWithDog) => ({
    pickup_route_order: p.default_pickup_order ?? 999,
    dropoff_route_order: p.default_dropoff_order ?? 999,
    pickup_at_jaimes: p.dog.lives_at_jaimes,
    dropoff_at_jaimes: p.dog.lives_at_jaimes,
  })
  return (a: PatternWithDog, b: PatternWithDog) =>
    compare(ordered(a), ordered(b)) || a.created_at.localeCompare(b.created_at)
}

const routeOf = (p: PatternWithDog, field: RouteField) =>
  field === 'pickup' ? p.default_route_number : p.default_dropoff_route_number

const toStop = (p: PatternWithDog): RouteStop => ({ id: p.dog_id, dog: p.dog, atJaimes: p.dog.lives_at_jaimes })

/** The weekly routes every day starts from. The Routes page changes single days. */
export function AdminTemplateRoutes() {
  const [day, setDay] = useState(new Date().getDay())
  const [patterns, setPatterns] = useState<PatternWithDog[] | null>(null)
  const [drivers, setDrivers] = useState<TemplateRoute[]>([])
  const [employees, setEmployees] = useState<{ id: string; display_name: string }[]>([])
  const [error, setError] = useState<string | null>(null)
  const latestLoad = useRef(0)

  async function load() {
    const thisLoad = ++latestLoad.current
    const [dogs, routes] = await Promise.all([
      supabase.from('dog_weekly_pattern').select('*, dog:dogs(*, client:clients(*))').eq('day_of_week', day),
      supabase.from('template_routes').select('*').eq('day_of_week', day),
    ])
    // Switching days quickly: only the newest request counts.
    if (thisLoad !== latestLoad.current) return
    const problem = dogs.error ?? routes.error
    if (problem) setError(`Couldn't load the template: ${problem.message}`)
    setPatterns((dogs.data as PatternWithDog[] | null) ?? [])
    setDrivers((routes.data as TemplateRoute[] | null) ?? [])
  }

  useEffect(() => {
    setPatterns(null)
    setError(null)
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day])

  useEffect(() => {
    supabase.rpc('list_active_employees').then(({ data }) => setEmployees(data ?? []))
  }, [])

  if (patterns === null) {
    return (
      <div className="flex justify-center py-10">
        <Spinner className="h-8 w-8" />
      </div>
    )
  }

  const listFor = (routeId: string, field: RouteField) =>
    patterns.filter((p) => routeOf(p, field) === Number(routeId)).sort(sortFor(field))
  const unassigned = (field: RouteField) =>
    patterns
      .filter((p) => routeOf(p, field) === null)
      .sort((a, b) => a.dog.name.localeCompare(b.dog.name))
      .map(toStop)

  /** Saves a route's dogs in order; '' takes the dogs off their route. */
  async function saveList(field: RouteField, routeId: string, dogIds: string[]) {
    const { error } = await supabase.rpc('set_template_route', {
      p_day_of_week: day,
      p_field: field,
      p_route_number: routeId ? Number(routeId) : null,
      p_dog_ids: dogIds,
      p_from: localTomorrow(),
    })
    setError(error ? `Couldn't save that change: ${error.message}` : null)
    return !error
  }

  async function handleAssign(dogId: string, field: RouteField, routeId: string) {
    // As on the Routes page, moving a pickup moves the dropoff with it.
    for (const f of field === 'pickup' ? (['pickup', 'dropoff'] as const) : (['dropoff'] as const)) {
      const others = routeId ? listFor(routeId, f).map((p) => p.dog_id).filter((id) => id !== dogId) : []
      if (!(await saveList(f, routeId, [...others, dogId]))) break
    }
    load()
  }

  async function handleReorder(routeId: string, field: RouteField, from: number, to: number) {
    if (from === to) return
    const ids = listFor(routeId, field).map((p) => p.dog_id)
    const [moved] = ids.splice(from, 1)
    ids.splice(to, 0, moved)
    await saveList(field, routeId, ids)
    load()
  }

  async function handleDriver(routeNumber: number, employeeId: string) {
    const { error } = await supabase.rpc('set_template_driver', {
      p_day_of_week: day,
      p_route_number: routeNumber,
      p_employee_id: employeeId || null,
      p_from: localTomorrow(),
    })
    setError(error ? `Couldn't change the driver: ${error.message}` : null)
    load()
  }

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-4">
        <h1 className="font-display text-2xl font-extrabold text-ocean-900">📋 Template Routes</h1>
        <Select
          value={day}
          onChange={(e) => setDay(Number(e.target.value))}
          aria-label="Day of the week"
          className="w-48"
        >
          {WEEKDAYS.map((name, i) => (
            <option key={name} value={i}>
              {name}
            </option>
          ))}
        </Select>
      </div>
      <p className="mb-6 text-sm text-ocean-700/70">
        Every {WEEKDAYS[day]} is set up from these routes. Changes start tomorrow and leave alone anything you changed
        for a single day on the Routes page.
      </p>

      {error && <p className="mb-6 rounded-xl bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">{error}</p>}

      <RouteBoard
        drivers={Object.fromEntries(drivers.map((d) => [d.route_number, { employeeId: d.employee_id }]))}
        employees={employees}
        routes={ROUTES}
        unassigned={{ pickup: unassigned('pickup'), dropoff: unassigned('dropoff') }}
        stopsFor={(routeId, field) => listFor(routeId, field).map(toStop)}
        onSetDriver={handleDriver}
        onAssign={handleAssign}
        onReorder={handleReorder}
      />
    </div>
  )
}
