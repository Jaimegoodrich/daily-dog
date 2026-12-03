import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabaseClient'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Input, Select } from '@/components/ui/Field'
import { Spinner } from '@/components/ui/Spinner'
import type { BillingNote } from '@/types/database'

type ClientOption = { id: string; main_name: string }
type NoteWithClient = BillingNote & { client: ClientOption | null }

function todayStr() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * Admin box for extra things to bill a family for on a day (grooming, a
 * leash, ...). They show under the family on the monthly report.
 */
export function BillingNotesEditor() {
  const [date, setDate] = useState(todayStr())
  const [clients, setClients] = useState<ClientOption[]>([])
  const [notes, setNotes] = useState<NoteWithClient[] | null>(null)
  const [clientId, setClientId] = useState('')
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    supabase
      .from('clients')
      .select('id, main_name')
      .order('main_name')
      .then(({ data }) => setClients((data as ClientOption[] | null) ?? []))
  }, [])

  async function load(day: string) {
    const { data, error } = await supabase
      .from('billing_notes')
      .select('*, client:clients(id, main_name)')
      .eq('date', day)
      .order('created_at')
    if (error) setError(error.message)
    setNotes((data as NoteWithClient[] | null) ?? [])
  }

  useEffect(() => {
    setNotes(null)
    setError(null)
    load(date)
  }, [date])

  async function handleAdd() {
    const note = draft.trim()
    if (!clientId) return setError('Choose a family.')
    if (!note) return setError('Write what to bill for.')
    setSaving(true)
    setError(null)
    const { error } = await supabase.from('billing_notes').insert({ client_id: clientId, date, note })
    setSaving(false)
    if (error) return setError(`Couldn't save: ${error.message}`)
    setDraft('')
    load(date)
  }

  async function handleDelete(n: NoteWithClient) {
    if (!confirm(`Remove the billing note for ${n.client?.main_name ?? 'this family'}: "${n.note}"?`)) return
    const { error } = await supabase.from('billing_notes').delete().eq('id', n.id)
    if (error) return setError(`Couldn't remove: ${error.message}`)
    load(date)
  }

  return (
    <Card className="mb-6">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-lg font-bold text-ocean-900">💵 Billing Notes</h2>
        <Input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} className="w-44" />
      </div>
      <p className="mb-3 text-sm text-ocean-700/70">
        Extra things to bill a family for, like grooming or a new leash. Shows on that family's monthly report.
      </p>

      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="sm:w-56">
          <Select value={clientId} onChange={(e) => setClientId(e.target.value)} aria-label="Family">
            <option value="">Choose family...</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.main_name}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex-1">
          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleAdd()}
            placeholder="e.g. Grooming – bath and nails, $45"
            aria-label="Billing note"
          />
        </div>
        <Button onClick={handleAdd} disabled={saving}>
          {saving ? <Spinner className="h-5 w-5 border-white/40 border-t-white" /> : 'Add'}
        </Button>
      </div>
      {error && <p className="mt-2 text-sm font-semibold text-red-600">{error}</p>}

      {notes === null ? (
        <div className="flex justify-center py-4">
          <Spinner className="h-6 w-6" />
        </div>
      ) : (
        notes.length > 0 && (
          <ul className="mt-3 flex flex-col gap-1 border-t border-sand-200 pt-3">
            {notes.map((n) => (
              <li key={n.id} className="flex items-start justify-between gap-3 text-sm text-ocean-800">
                <span>
                  <span className="font-semibold">{n.client?.main_name ?? 'Unknown family'}:</span> {n.note}
                </span>
                <button
                  onClick={() => handleDelete(n)}
                  className="shrink-0 text-ocean-700/50 hover:text-red-600"
                  aria-label="Remove billing note"
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )
      )}
    </Card>
  )
}
