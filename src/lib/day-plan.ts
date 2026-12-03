import { hhmmFromMinutes } from './cal-gap'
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
        eventId: typeof m.eventId === 'string' ? m.eventId : undefined,
        done: Boolean(m.done),
        resume: typeof m.resume === 'string' ? m.resume : undefined,
      })
      if (moves.length >= MAX_MOVES) break
    }
    out.push({
      date,
      mission: typeof p.mission === 'string' ? p.mission : '',
      obstacle: typeof p.obstacle === 'string' ? p.obstacle : undefined,
      ifThen: typeof p.ifThen === 'string' ? p.ifThen : undefined,
      moves,
      shutdownAt: typeof p.shutdownAt === 'string' ? p.shutdownAt : undefined,
      weekMoved: typeof p.weekMoved === 'string' ? p.weekMoved : undefined,
      weekStalled: typeof p.weekStalled === 'string' ? p.weekStalled : undefined,
      weekCut: typeof p.weekCut === 'string' ? p.weekCut : undefined,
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
      obstacle: (keep.obstacle ?? '').trim() ? keep.obstacle : other.obstacle,
      ifThen: (keep.ifThen ?? '').trim() ? keep.ifThen : other.ifThen,
      moves: keep.moves.length ? keep.moves : other.moves,
      shutdownAt: keep.shutdownAt || other.shutdownAt,
      weekMoved: (keep.weekMoved ?? '').trim() ? keep.weekMoved : other.weekMoved,
      weekStalled: (keep.weekStalled ?? '').trim() ? keep.weekStalled : other.weekStalled,
      weekCut: (keep.weekCut ?? '').trim() ? keep.weekCut : other.weekCut,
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

export function highIqEndMinutes(settings?: { highIqEnd?: number }) {
  const n = settings?.highIqEnd
  if (typeof n !== 'number' || !Number.isFinite(n)) return HIGH_IQ_END
  return Math.min(18 * 60, Math.max(8 * 60, Math.round(n)))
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

function ceil5(mins: number) {
  return Math.ceil(Math.max(0, mins) / 5) * 5
}

function timedBlocks(events: CalEvent[]) {
  return events
    .filter((e) => !e.allDay && e.start)
    .map((e) => {
      const start = minutesOf(e.start!)
      const end = e.end ? minutesOf(e.end) : start + 30
      return { start, end: Math.max(end, start + 5) }
    })
    .sort((a, b) => a.start - b.start)
}

/** Next open clock slot after now. Duration shortens to fit the next meeting. */
export function nextFreeSlot(events: CalEvent[], clockMin: number, duration = 60) {
  const blocks = timedBlocks(events)
  let cursor = ceil5(clockMin)
  for (const b of blocks) {
    if (b.start <= cursor && b.end > cursor) cursor = ceil5(b.end)
  }
  for (const b of blocks) {
    if (b.end <= cursor) continue
    if (b.start > cursor) {
      const gap = b.start - cursor
      if (gap >= 25) {
        const end = Math.min(cursor + duration, b.start)
        return { start: hhmmFromMinutes(cursor), end: hhmmFromMinutes(end), startMin: cursor, endMin: end }
      }
    }
    cursor = Math.max(cursor, ceil5(b.end))
  }
  const end = Math.min(24 * 60 - 5, Math.max(cursor + 25, cursor + duration))
  return { start: hhmmFromMinutes(cursor), end: hhmmFromMinutes(end), startMin: cursor, endMin: end }
}

export function eventForMove(move: DayMove, events: CalEvent[]) {
  if (move.eventId) {
    const hit = events.find((e) => e.id === move.eventId)
    if (hit) return hit
  }
  const title = move.title.trim().toLowerCase()
  if (!title) return undefined
  const timed = events.filter((e) => !e.allDay && e.start && e.title.trim().toLowerCase() === title)
  if (timed.length === 1) return timed[0]
  return undefined
}

export function unscheduledMoves(plan: DayPlan, events: CalEvent[]) {
  return plan.moves.filter((m) => !m.done && !eventForMove(m, events))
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

/** Start-of-day residue: skipped-shutdown moves plus dated tasks that slipped. */
export function unfinishedYesterday(
  state: Pick<State, 'dayPlans' | 'tasks'>,
  today: string,
  yesterday: string,
): { key: string; title: string; taskId?: string }[] {
  const todayTitles = new Set(
    (state.dayPlans.find((p) => p.date === today)?.moves ?? []).map((m) => m.title.trim().toLowerCase()),
  )
  const yPlan = state.dayPlans.find((p) => p.date === yesterday)
  const leftoverMoves =
    yPlan && !yPlan.shutdownAt
      ? yPlan.moves.filter((m) => !m.done && !todayTitles.has(m.title.trim().toLowerCase()))
      : []
  const leftoverMoveTaskIds = new Set(leftoverMoves.map((m) => m.taskId).filter((id): id is string => Boolean(id)))
  const leftoverTasks = state.tasks.filter(
    (t) =>
      !t.completed &&
      t.due === yesterday &&
      !leftoverMoveTaskIds.has(t.id) &&
      !todayTitles.has(t.title.trim().toLowerCase()),
  )
  return [
    ...leftoverMoves.map((m) => ({ key: `m-${m.id}`, title: m.title, taskId: m.taskId })),
    ...leftoverTasks.map((t) => ({ key: `t-${t.id}`, title: t.title, taskId: t.id })),
  ].slice(0, 5)
}
