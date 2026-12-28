import { DndContext, MouseSensor, TouchSensor, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Card } from '@/components/ui/Card'
import { Select } from '@/components/ui/Field'
import type { Client, Dog } from '@/types/database'

export type RouteField = 'pickup' | 'dropoff'
export type RouteStop = { id: string; dog: Dog & { client: Client }; atJaimes: boolean }
export type RouteOption = { id: string; route_number: number }

/**
 * Drivers, unassigned dogs, and each route's pickup and dropoff order. Shared
 * by the Routes page (one day) and the Template Routes page (every week).
 */
export function RouteBoard({
  drivers,
  employees,
  routes,
  unassigned,
  stopsFor,
  onSetDriver,
  onAssign,
  onReorder,
  onSetAtJaimes,
}: {
  /** What to show on the card for each route number. */
  drivers: Record<number, { employeeId: string | null; status?: string } | undefined>
  employees: { id: string; display_name: string }[]
  routes: RouteOption[]
  unassigned: Record<RouteField, RouteStop[]>
  stopsFor: (routeId: string, field: RouteField) => RouteStop[]
  onSetDriver: (routeNumber: number, employeeId: string) => void
  /** routeId is '' to take the dog off its route. */
  onAssign: (stopId: string, field: RouteField, routeId: string) => void
  onReorder: (routeId: string, field: RouteField, fromIndex: number, toIndex: number) => void
  /** Leave out to hide the "at Jaime's" choices. */
  onSetAtJaimes?: (stopId: string, field: RouteField, atJaimes: boolean) => void
}) {
  return (
    <>
      <div className="mb-8 grid grid-cols-1 gap-4 sm:grid-cols-3">
        {[1, 2, 3].map((num) => (
          <Card key={num}>
            <p className="mb-2 font-display font-bold text-ocean-900">Route {num}</p>
            <Select
              value={drivers[num]?.employeeId ?? ''}
              onChange={(e) => onSetDriver(num, e.target.value)}
              aria-label={`Driver for Route ${num}`}
            >
              <option value="">Unassigned</option>
              {employees.map((emp) => (
                <option key={emp.id} value={emp.id}>
                  {emp.display_name}
                </option>
              ))}
            </Select>
            {drivers[num]?.status && (
              <p className="mt-2 text-xs font-semibold text-ocean-700/60">{drivers[num].status}</p>
            )}
          </Card>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        {(['pickup', 'dropoff'] as const).map((field) => (
          <div key={field}>
            <h2 className="mb-3 font-display text-lg font-bold text-ocean-800">
              Unassigned {field === 'pickup' ? 'Pickups' : 'Dropoffs'}
            </h2>
            <div className="flex flex-col gap-2">
              {unassigned[field].map((stop) => (
                <UnassignedRow
                  key={stop.id}
                  entry={stop}
                  routes={routes}
                  onAssign={(routeId) => onAssign(stop.id, field, routeId)}
                />
              ))}
              {unassigned[field].length === 0 && <p className="text-sm text-ocean-700/50">All assigned.</p>}
            </div>
          </div>
        ))}
      </div>

      {routes.map((route) => (
        <div key={route.id} className="mt-8">
          <h2 className="mb-3 font-display text-xl font-bold text-ocean-900">Route {route.route_number} Order</h2>
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
            {(['pickup', 'dropoff'] as const).map((field) => (
              <OrderedList
                key={field}
                title={field === 'pickup' ? 'Pickups' : 'Dropoffs'}
                list={stopsFor(route.id, field)}
                onReorder={(from, to) => onReorder(route.id, field, from, to)}
                routes={routes}
                currentRouteId={route.id}
                field={field}
                onMove={(id, routeId) => onAssign(id, field, routeId)}
                onSetAtJaimes={onSetAtJaimes && ((id, value) => onSetAtJaimes(id, field, value))}
                onRemove={(id) => onAssign(id, field, '')}
              />
            ))}
          </div>
        </div>
      ))}
    </>
  )
}

function UnassignedRow({
  entry,
  routes,
  onAssign,
}: {
  entry: RouteStop
  routes: RouteOption[]
  onAssign: (routeId: string) => void
}) {
  return (
    <Card className="flex items-center justify-between">
      <div>
        <p className="font-semibold text-ocean-900">{entry.dog.name}</p>
        <p className="text-xs text-ocean-700/60">{entry.dog.client.main_name}</p>
      </div>
      <Select defaultValue="" onChange={(e) => e.target.value && onAssign(e.target.value)} className="w-40">
        <option value="">Assign to...</option>
        {routes.map((r) => (
          <option key={r.id} value={r.id}>
            Route {r.route_number}
          </option>
        ))}
      </Select>
    </Card>
  )
}

function OrderedList({
  title,
  list,
  routes,
  currentRouteId,
  field,
  onReorder,
  onMove,
  onSetAtJaimes,
  onRemove,
}: {
  title: string
  list: RouteStop[]
  routes: RouteOption[]
  currentRouteId: string
  field: 'pickup' | 'dropoff'
  onReorder: (fromIndex: number, toIndex: number) => void
  onMove: (id: string, routeId: string) => void
  onSetAtJaimes?: (id: string, atJaimes: boolean) => void
  onRemove: (id: string) => void
}) {
  // Separate sensors per dnd-kit's own guidance: a distance-based constraint
  // (mouse) doesn't translate well to touch, where the browser needs a
  // clearer "this is a drag, not a scroll" signal — a short long-press delay
  // instead.
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 8 } })
  )

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event
    if (!over || active.id === over.id) return
    const fromIndex = list.findIndex((e) => e.id === active.id)
    const toIndex = list.findIndex((e) => e.id === over.id)
    if (fromIndex === -1 || toIndex === -1) return
    onReorder(fromIndex, toIndex)
  }

  return (
    <div>
      <p className="mb-2 font-semibold text-ocean-800">{title}</p>
      <DndContext sensors={sensors} onDragEnd={handleDragEnd}>
        <SortableContext items={list.map((e) => e.id)} strategy={verticalListSortingStrategy}>
          <div className="flex flex-col gap-2">
            {list.map((entry, i) => (
              <SortableRow
                key={entry.id}
                entry={entry}
                index={i}
                otherRoutes={routes.filter((r) => r.id !== currentRouteId)}
                field={field}
                onMove={onMove}
                onSetAtJaimes={onSetAtJaimes}
                onRemove={onRemove}
              />
            ))}
            {list.length === 0 && <p className="text-sm text-ocean-700/50">None assigned.</p>}
          </div>
        </SortableContext>
      </DndContext>
    </div>
  )
}

function SortableRow({
  entry,
  index,
  otherRoutes,
  field,
  onMove,
  onSetAtJaimes,
  onRemove,
}: {
  entry: RouteStop
  index: number
  otherRoutes: RouteOption[]
  field: 'pickup' | 'dropoff'
  onMove: (id: string, routeId: string) => void
  onSetAtJaimes?: (id: string, atJaimes: boolean) => void
  onRemove: (id: string) => void
}) {
  const { atJaimes } = entry
  const verb = field === 'pickup' ? 'Pick up' : 'Drop'

  function handleMenu(value: string) {
    if (value === 'jaimes') onSetAtJaimes?.(entry.id, true)
    else if (value === 'home') onSetAtJaimes?.(entry.id, false)
    else if (value) onMove(entry.id, value)
  }

  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: entry.id })

  return (
    <Card
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`flex items-center justify-between py-2 ${isDragging ? 'relative z-10 shadow-lg' : ''}`}
    >
      <p
        {...attributes}
        {...listeners}
        onContextMenu={(e) => e.preventDefault()}
        className="flex flex-1 cursor-grab select-none items-center gap-2 self-stretch py-2 font-semibold text-ocean-900 active:cursor-grabbing"
        style={{ touchAction: 'none', WebkitTouchCallout: 'none', WebkitUserSelect: 'none' }}
      >
        <span className="text-xl text-ocean-700/40" aria-hidden>
          ⠿
        </span>
        {index + 1}. {entry.dog.name}
        {atJaimes && (
          <span className="rounded-full bg-sun-100 px-2 py-0.5 text-xs font-semibold text-sun-800">
            🏡 {verb} at Jaime's
          </span>
        )}
      </p>
      <div className="flex items-center gap-3 text-sm">
        <Select
          value=""
          onChange={(e) => handleMenu(e.target.value)}
          aria-label={`Move ${entry.dog.name} to another route or place`}
          className="w-28! px-2! py-1! text-sm"
        >
          <option value="">Move to...</option>
          {otherRoutes.map((r) => (
            <option key={r.id} value={r.id}>
              Route {r.route_number}
            </option>
          ))}
          {/* Dogs that live at Jaime's have no other home to go to. */}
          {!onSetAtJaimes || entry.dog.lives_at_jaimes ? null : atJaimes ? (
            <option value="home">{field === 'pickup' ? 'Pick up at home' : 'Drop at home'}</option>
          ) : (
            <option value="jaimes">{verb} at Jaime's</option>
          )}
        </Select>
        <button onClick={() => onRemove(entry.id)} className="text-ocean-700">
          ✕
        </button>
      </div>
    </Card>
  )
}
