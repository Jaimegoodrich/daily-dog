import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabaseClient'
import type { Client, Dog, Route, ScheduleEntry } from '@/types/database'

export type EntryWithDog = ScheduleEntry & { dog: Dog & { client: Client } }
export type EmployeeOption = { id: string; display_name: string }

export function dayOfWeek(dateStr: string) {
  return new Date(dateStr + 'T00:00:00').getDay()
}

/**
 * Loads a day's routes, schedule entries, and active employees, and exposes
 * the mutations for assigning dogs to routes.
 *
 * Everything here is for this one day. Each change is flagged as an override
 * so that later edits to the weekly template (Template Routes page) don't undo it.
 */
export function useRoutesForDay(date: string) {
  const [routes, setRoutes] = useState<Route[]>([])
  const [entries, setEntries] = useState<EntryWithDog[]>([])
  const [employees, setEmployees] = useState<EmployeeOption[]>([])
  const [loading, setLoading] = useState(true)
  // Set when the day's automatic setup fails (usually a database update that
  // hasn't been run yet), so it's visible instead of routes silently empty.
  const [setupError, setSetupError] = useState<string | null>(null)

  async function load(showSpinner = true) {
    if (showSpinner) setLoading(true)
    // Safety net: backfill this month's recurring hike days even if nobody
    // has opened the Weekly Schedule page for it yet.
    const [year, month] = date.split('-').map(Number)
    const { error: ensureError } = await supabase.rpc('ensure_schedule_for_month', { p_year: year, p_month: month })
    // Set up the day's routes, drivers and dogs from the weekly template.
    const { error: applyError } = await supabase.rpc('apply_default_routes_for_date', { p_date: date })
    setSetupError(ensureError?.message ?? applyError?.message ?? null)

    const [{ data: routeData }, { data: entryData }, { data: employeeData }] = await Promise.all([
      supabase.from('routes').select('*').eq('date', date).order('route_number'),
      // Includes cancelled entries — callers that only care about active
      // routing (like the Routes page) should filter those out themselves;
      // callers that need to display cancellations (like the Calendar page)
      // can use the full set.
      supabase
        .from('schedule_entries')
        .select('*, dog:dogs(*, client:clients(*))')
        .or(`scheduled_pickup_date.eq.${date},scheduled_dropoff_date.eq.${date}`),
      supabase.rpc('list_active_employees'),
    ])
    setRoutes(routeData ?? [])
    setEntries((entryData as EntryWithDog[] | null) ?? [])
    setEmployees(employeeData ?? [])
    setLoading(false)
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date])

  async function setRouteEmployee(routeNumber: number, employeeId: string) {
    const { error } = await supabase.rpc('set_route_employee', {
      p_date: date,
      p_route_number: routeNumber,
      p_employee_id: employeeId || null,
    })
    if (error) alert(`Couldn't change the driver: ${error.message}`)
    load(false)
  }

  async function assign(entryId: string, routeId: string, fields: ('pickup' | 'dropoff')[]) {
    const entry = entries.find((e) => e.id === entryId)
    if (!entry) return
    const update: Record<string, string | number | boolean | null> = {}
    for (const field of fields) {
      const routeKey = field === 'pickup' ? 'pickup_route_id' : 'dropoff_route_id'
      const orderKey = field === 'pickup' ? 'pickup_route_order' : 'dropoff_route_order'
      update[routeKey] = routeId || null
      update[orderKey] = entries.filter((e) => e[routeKey] === routeId).length
      update[field === 'pickup' ? 'pickup_override' : 'dropoff_override'] = true
    }
    const { error } = await supabase.from('schedule_entries').update(update).eq('id', entryId)
    if (error) alert(`Couldn't save that change: ${error.message}`)
    load(false)
  }

  // A one-day change of place for that leg; doesn't carry to future weeks.
  async function setAtJaimes(entryId: string, field: 'pickup' | 'dropoff', atJaimes: boolean) {
    await supabase
      .from('schedule_entries')
      .update({ [field === 'pickup' ? 'pickup_at_jaimes' : 'dropoff_at_jaimes']: atJaimes })
      .eq('id', entryId)
    load(false)
  }

  // Dogs almost always ride home on the route that picked them up, so moving
  // a pickup moves that day's drop off with it. Drop offs can still be moved
  // on their own for the rare split.
  function assignPickup(entryId: string, routeId: string) {
    const entry = entries.find((e) => e.id === entryId)
    const sameDayDropoff = entry?.scheduled_pickup_date === date && entry.scheduled_dropoff_date === date
    return assign(entryId, routeId, sameDayDropoff ? ['pickup', 'dropoff'] : ['pickup'])
  }
  const assignDropoff = (entryId: string, routeId: string) => assign(entryId, routeId, ['dropoff'])

  async function reorder(
    list: EntryWithDog[],
    field: 'pickup_route_order' | 'dropoff_route_order',
    fromIndex: number,
    toIndex: number
  ) {
    if (fromIndex === toIndex) return
    const reordered = [...list]
    const [moved] = reordered.splice(fromIndex, 1)
    reordered.splice(toIndex, 0, moved)
    const override = field === 'pickup_route_order' ? 'pickup_override' : 'dropoff_override'
    const results = await Promise.all(
      reordered.map((entry, i) =>
        supabase.from('schedule_entries').update({ [field]: i, [override]: true }).eq('id', entry.id)
      )
    )
    const failed = results.find((r) => r.error)
    if (failed?.error) alert(`Couldn't save the new order: ${failed.error.message}`)
    load(false)
  }

  return {
    routes,
    entries,
    employees,
    loading,
    setupError,
    load,
    setRouteEmployee,
    setAtJaimes,
    assignPickup,
    assignDropoff,
    reorder,
  }
}
