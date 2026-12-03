import { supabase } from '@/lib/supabaseClient'

/** People who can take a boarding dog for some or all of a stay instead of Jaime's house. */
export const SITTERS = ['Lauren', 'Brenda']

/** date -> sitter, for the days of one stay spent with a sitter. Days not listed are at Jaime's. */
export type SitterDays = Record<string, string>

/**
 * Sitter days for each of the given stays. Errors are ignored (an empty result),
 * so pages keep working if the sitter migration hasn't been run yet.
 */
export async function fetchSitterDays(stayIds: string[]): Promise<Map<string, SitterDays>> {
  const byStay = new Map<string, SitterDays>()
  if (stayIds.length === 0) return byStay
  const { data } = await supabase.from('boarding_sitter_days').select('stay_id, date, sitter').in('stay_id', stayIds)
  for (const row of (data as { stay_id: string; date: string; sitter: string }[] | null) ?? []) {
    if (!byStay.has(row.stay_id)) byStay.set(row.stay_id, {})
    byStay.get(row.stay_id)![row.date] = row.sitter
  }
  return byStay
}

/** Groups dates by sitter, in date order: [["Lauren", ["2026-12-03", ...]], ...] */
export function datesBySitter(days: SitterDays, dates?: string[]): [string, string[]][] {
  const groups = new Map<string, string[]>()
  for (const date of (dates ?? Object.keys(days)).slice().sort()) {
    const sitter = days[date]
    if (!sitter) continue
    if (!groups.has(sitter)) groups.set(sitter, [])
    groups.get(sitter)!.push(date)
  }
  return [...groups.entries()]
}
