import { minutesOf } from './dates'
import { currentMilestone } from './project-engine'
import { uid } from './id'
import type { CalEvent, DayMove, DayPlan, State } from './types'

export const MAX_MOVES = 3
export const HIGH_IQ_END = 12 * 60

export function emptyPlan(date: string): DayPlan {
  return { date, mission: '', moves: [] }
}

export function normalizeDayPlans(raw: unknown): DayPlan[] {
  if (!Array.isArray(raw)) return []
  const out: DayPlan[] = []
  const seen = new Set<string>()
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue
    const p = row as Partial<DayPlan>
    const date = typeof p.date === 'string' ? p.date.slice(0, 10) : ''
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || seen.has(date)) continue
    seen.add(date)
    const moves: DayMove[] = []
    for (const m of Array.isArray(p.moves) ? p.moves : []) {
      if (!m || typeof m !== 'object') continue
      const title = typeof m.title === 'string' ? m.title.trim() : ''
      if (!title) continue
      moves.push({
        id: typeof m.id === 'string' && m.id ? m.id : uid(),
        title,
        taskId: typeof m.taskId === 'string' ? m.taskId : undefined,
        done: Boolean(m.done),
      })
      if (moves.length >= MAX_MOVES) break
    }
    out.push({
      date,
      mission: typeof p.mission === 'string' ? p.mission : '',
      moves,
      shutdownAt: typeof p.shutdownAt === 'string' ? p.shutdownAt : undefined,
    })
  }
  return out.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 45)
}

export function mergeDayPlans(local: DayPlan[] | undefined, remote: DayPlan[] | undefined, preferLocal: boolean): DayPlan[] {
  const map = new Map<string, DayPlan>()
  const first = preferLocal ? remote : local
  const second = preferLocal ? local : remote
  for (const p of first ?? []) map.set(p.date, p)
  for (const p of second ?? []) {
    const prev = map.get(p.date)
    if (!prev) {
      map.set(p.date, p)
      continue
    }
    const keep = preferLocal ? (local ?? []).find((x) => x.date === p.date) ?? p : p
    const other = keep === p ? prev : p
    map.set(p.date, {
      date: keep.date,
      mission: keep.mission.trim() ? keep.mission : other.mission,
      moves: keep.moves.length ? keep.moves : other.moves,
      shutdownAt: keep.shutdownAt || other.shutdownAt,
    })
  }
  return [...map.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 45)
}

export function planFor(state: Pick<State, 'dayPlans' | 'journal'>, date: string): DayPlan {
  const saved = state.dayPlans.find((p) => p.date === date)
  if (saved) return saved
  const journal = state.journal.find((j) => j.date === date)
  const mission = journal?.shortTermGoal?.trim() ?? ''
  const fromJournal = (journal?.actionsToday ?? '')
    .split(/\n+/)
    .map((line) => line.replace(/^\s*(?:\d+[.)]\s*|[-*•]\s*)/, '').trim())
    .filter(Boolean)
    .slice(0, MAX_MOVES)
    .map((title, i): DayMove => ({ id: `j-${date}-${i}`, title, done: false }))
  return { date, mission, moves: fromJournal }
}

export function isHighIqWindow(clockMin: number, end = HIGH_IQ_END) {
  return clockMin < end
}

export function currentBlock(events: CalEvent[], clockMin: number) {
  const timed = events
    .filter((e) => !e.allDay && e.start)
    .sort((a, b) => (a.start ?? '').localeCompare(b.start ?? ''))
  for (const e of timed) {
    const start = minutesOf(e.start!)
    const end = e.end ? minutesOf(e.end) : start + 30
    if (clockMin >= start && clockMin < end) return e
  }
  return undefined
}

export function nextBlock(events: CalEvent[], clockMin: number) {
  return events
    .filter((e) => !e.allDay && e.start && minutesOf(e.start) > clockMin)
    .sort((a, b) => (a.start ?? '').localeCompare(b.start ?? ''))[0]
}

export function firstOpenMove(plan: DayPlan) {
  return plan.moves.find((m) => !m.done)
}

export function suggestedMoves(state: State, date: string): string[] {
  const titles: string[] = []
  for (const p of state.projects.filter((x) => x.state === 'active')) {
    const ms = state.milestones.filter((m) => m.projectId === p.id)
    const cur = currentMilestone(ms)
    if (cur) titles.push(`${cur.name} — ${p.name}`)
    if (titles.length >= MAX_MOVES) break
  }
  for (const t of state.tasks) {
    if (titles.length >= MAX_MOVES) break
    if (t.completed || t.blocked || t.waitingOn || t.decision) continue
    if (t.due && t.due < date && !t.googleId) titles.push(t.title)
  }
  return titles.slice(0, MAX_MOVES)
}

export function isWeekCloseDay(date: Date, weekStartsOn: 0 | 1) {
  const end = weekStartsOn === 1 ? 0 : 6
  return date.getDay() === end
}
