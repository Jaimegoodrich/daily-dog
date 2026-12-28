import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Input } from '@/components/ui/Field'
import { Spinner } from '@/components/ui/Spinner'
import { RouteBoard, type RouteField, type RouteStop } from '@/components/RouteBoard'
import { useRoutesForDay, type EntryWithDog } from '@/hooks/useRoutesForDay'
import { comparePickups, compareDropoffs } from '@/lib/routeOrder'

function todayStr() {
  return new Date().toISOString().slice(0, 10)
}

function toStop(entry: EntryWithDog, field: RouteField): RouteStop {
  return {
    id: entry.id,
    dog: entry.dog,
    atJaimes: field === 'pickup' ? entry.pickup_at_jaimes : entry.dropoff_at_jaimes,
  }
}

export function AdminRoutes() {
  const [date, setDate] = useState(todayStr())
  const {
    routes,
    entries,
    employees,
    loading,
    setupError,
    setRouteEmployee,
    setAtJaimes,
    assignPickup,
    assignDropoff,
    reorder,
  } = useRoutesForDay(date)
  if (loading) {
    return (
      <div className="flex justify-center py-10">
        <Spinner className="h-8 w-8" />
      </div>
    )
  }

  // Only hikes go on routes; a boarding booking's days are hikes of their own.
  const activeEntries = entries.filter((e) => !e.cancelled && e.type === 'hike')
  const unassignedPickups = activeEntries.filter((e) => e.scheduled_pickup_date === date && !e.pickup_route_id)
  const unassignedDropoffs = activeEntries.filter(
    (e) => e.scheduled_dropoff_date === date && !e.dropoff_route_id && !e.late_pickup_by_owner
  )
  const listFor = (routeId: string, field: RouteField) =>
    field === 'pickup'
      ? activeEntries.filter((e) => e.pickup_route_id === routeId).sort(comparePickups)
      : activeEntries.filter((e) => e.dropoff_route_id === routeId).sort(compareDropoffs)

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-4">
        <h1 className="font-display text-2xl font-extrabold text-ocean-900">🗺️ Routes</h1>
        <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="w-48" />
      </div>
      <p className="mb-6 text-sm text-ocean-700/70">
        Changes here are for this day only. To change every week, use{' '}
        <Link to="/admin/template-routes" className="font-semibold text-ocean-600 hover:underline">
          Template Routes
        </Link>
        .
      </p>

      {setupError && (
        <p className="mb-6 rounded-xl bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">
          Couldn't set up this day's routes automatically: {setupError}
        </p>
      )}

      <RouteBoard
        drivers={Object.fromEntries(
          routes.map((r) => [r.route_number, { employeeId: r.employee_id, status: r.status }])
        )}
        employees={employees}
        routes={routes}
        unassigned={{
          pickup: unassignedPickups.map((e) => toStop(e, 'pickup')),
          dropoff: unassignedDropoffs.map((e) => toStop(e, 'dropoff')),
        }}
        stopsFor={(routeId, field) => listFor(routeId, field).map((e) => toStop(e, field))}
        onSetDriver={setRouteEmployee}
        onAssign={(id, field, routeId) => (field === 'pickup' ? assignPickup : assignDropoff)(id, routeId)}
        onReorder={(routeId, field, from, to) =>
          reorder(listFor(routeId, field), field === 'pickup' ? 'pickup_route_order' : 'dropoff_route_order', from, to)
        }
        onSetAtJaimes={setAtJaimes}
      />
    </div>
  )
}
