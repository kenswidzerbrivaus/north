import { useMemo, useRef, useState } from 'react'
import { DayClock } from '../components/DayClock'
import { Continuance } from '../components/Continuance'
import { Check } from '../components/ui'
import { hhmmFromMinutes, roundDown5, stashCalGap } from '../lib/cal-gap'
import {
  currentBlock,
  eventForMove,
  firstOpenMove,
  highIqEndMinutes,
  isHighIqWindow,
  isWeekCloseDay,
  MAX_MOVES,
  nextBlock,
  nextFreeSlot,
  planFor,
  suggestedMoves,
  unfinishedYesterday,
  unscheduledMoves,
} from '../lib/day-plan'
import { formatBoardDate, formatTime, localDay, minutesOf, parseISO, shiftISO, toISO, todayISO } from '../lib/dates'
import { uid } from '../lib/id'
import { habitDone, isHabitDue } from '../lib/habits'
import { linkedGoalId } from '../lib/goal-engine'
import { exceptions, pendingDecisions } from '../lib/project-engine'
import { mergeCalendars, useGoogleCalendar } from '../google'
import type { DayMove, DoorKind, Route, Task } from '../lib/types'
import { useStore } from '../store'
import { formatRemain, useTimer } from '../timer'
import { MorningRoutine } from './MorningRoutine'

type CaptureKind = 'inbox' | 'move' | 'decision' | 'wait'

function sephoHello(name: string) {
  const h = new Date().getHours()
  const sir = name.trim() || 'sir'
  if (h < 5) return `Still online, ${sir}.`
  if (h < 12) return `Good morning, ${sir}.`
  if (h < 17) return `Good afternoon, ${sir}.`
  if (h < 21) return `Good evening, ${sir}.`
  return `Running quiet, ${sir}.`
}

function nowMinutes() {
  const n = new Date()
  return n.getHours() * 60 + n.getMinutes()
}

function blockRemain(endMin: number, clockMin: number) {
  const left = Math.max(0, endMin - clockMin)
  const h = Math.floor(left / 60)
  const m = left % 60
  if (h <= 0 && m <= 0) return 'Ending'
  if (h <= 0) return `${m}m left in this block`
  return `${h}h ${m}m left in this block`
}

export function Today({ go }: { go: (r: Route) => void }) {
  const { state, updateTask, toggleTask, setHabitCount, addTask, addEvent, resolveDecision, resolveWaiting, upsertDayPlan, upsertJournal } =
    useStore()
  const [cont, setCont] = useState<{ taskId: string; moveId?: string } | null>(null)
  const [quick, setQuick] = useState('')
  const [kind, setKind] = useState<CaptureKind>('inbox')
  const [door, setDoor] = useState<DoorKind>('two')
  const resumeRef = useRef<HTMLInputElement>(null)
  const gcal = useGoogleCalendar()
  const timer = useTimer()
  const today = todayISO()
  const yesterday = shiftISO(today, -1)
  const date = parseISO(today)
  const clock = nowMinutes()
  const plan = planFor(state, today)
  const iqEnd = highIqEndMinutes(state.settings)
  const highIq = isHighIqWindow(clock, iqEnd)
  const closed = Boolean(plan.shutdownAt)
  const launched = (state.journal.find((j) => j.date === today)?.morningChecks ?? [false, false, false]).every(Boolean)

  const events = mergeCalendars(state.events, gcal.events)
    .filter((e) => e.date === today)
    .sort((a, b) => (a.start ?? '99:99').localeCompare(b.start ?? '99:99') || a.title.localeCompare(b.title))

  const liveBlock = currentBlock(events, clock)
  const upcoming = nextBlock(events, clock)
  const openMove = firstOpenMove(plan)

  const nowTask = liveBlock
    ? state.tasks.find((t) => t.eventId === liveBlock.id || (liveBlock.googleId && t.googleId === liveBlock.googleId && t.due === today))
    : openMove?.taskId
      ? state.tasks.find((t) => t.id === openMove.taskId)
      : undefined

  const nowTitle = liveBlock?.title ?? openMove?.title
  const nowTaskId = nowTask?.id ?? openMove?.taskId

  const inbox = state.tasks.filter((t) => !t.completed && t.listId === 'inbox' && !t.due && !t.decision && !t.waitingOn)
  const leftover = unfinishedYesterday(state, today, yesterday)
  const decisions = [
    ...state.tasks.filter((t) => t.decision && !t.completed),
    ...pendingDecisions(state.projectDecisions),
  ].slice(0, 5)
  const waiting = [
    ...state.tasks
      .filter((t) => t.waitingOn && !t.completed)
      .map((t) => ({ id: t.id, person: t.waitingOn!, title: t.title, projectId: t.projectId, kind: 'task' as const })),
    ...state.waitingOnItems
      .filter((w) => w.status === 'open' || w.status === 'overdue')
      .map((w) => ({ id: w.id, person: w.person, title: w.deliverable, projectId: w.projectId, kind: 'wait' as const })),
  ].slice(0, 5)
  const attn = exceptions(state).slice(0, 3)
  const weekClose = isWeekCloseDay(date, state.settings.weekStartsOn)
  const weekStart = (() => {
    const d = new Date(date)
    const back = (d.getDay() - state.settings.weekStartsOn + 7) % 7
    d.setDate(d.getDate() - back)
    return d
  })()
  const weekStartISO = toISO(weekStart)
  const weekFocus = Math.round(
    state.sessions
      .filter((s) => s.mode === 'focus' && localDay(s.endedAt) >= weekStartISO && localDay(s.endedAt) <= today)
      .reduce((n, s) => n + s.seconds, 0) / 60,
  )

  const habits = useMemo(() => {
    const seen = new Set<string>()
    return state.habits.filter((h) => {
      if (h.archived || !isHabitDue(h, date)) return false
      const key = h.name.trim().toLowerCase()
      if (key && seen.has(key)) return false
      if (key) seen.add(key)
      return true
    })
  }, [date, state.habits])

  const savePlan = (patch: Partial<typeof plan>) => {
    upsertDayPlan(today, { ...plan, ...patch })
  }

  const systemsDone = habits.every((h) => habitDone(h, state.habitLogs, today))
  const launchSettled = launched && systemsDone

  const addMove = (title: string, taskId?: string) => {
    if (plan.moves.length >= MAX_MOVES) return
    savePlan({ moves: [...plan.moves, { id: uid(), title, taskId, done: false }] })
  }

  const patchMove = (id: string, next: Partial<DayMove>) => {
    savePlan({ moves: plan.moves.map((m) => (m.id === id ? { ...m, ...next } : m)) })
  }

  const capture = () => {
    const title = quick.trim()
    if (!title) return
    if (kind === 'move') addMove(title)
    else if (kind === 'decision') addTask({ title, decision: true, door, listId: 'inbox' }, { calendar: false })
    else if (kind === 'wait') {
      const [who, rest] = title.split(/—|-/).map((s) => s.trim())
      addTask({ title, waitingOn: rest ? who : title, listId: 'inbox' }, { calendar: false })
    } else addTask({ title, listId: 'inbox' }, { calendar: false })
    setQuick('')
  }

  const promote = (task: Task) => {
    if (plan.moves.length >= MAX_MOVES) return
    updateTask(task.id, { due: today })
    addMove(task.title, task.id)
  }

  const reopenMove = (move: DayMove) => {
    patchMove(move.id, { done: false })
    if (move.taskId) {
      const linked = state.tasks.find((t) => t.id === move.taskId)
      if (linked?.completed) toggleTask(linked.id)
    }
  }

  const finishMove = (move: DayMove) => {
    patchMove(move.id, { done: true })
    if (move.taskId) setCont({ taskId: move.taskId, moveId: move.id })
  }

  const dropMove = (id: string) => {
    savePlan({ moves: plan.moves.filter((m) => m.id !== id) })
  }

  const shutdown = () => {
    const leftoverMoves = plan.moves.filter((m) => !m.done).map((m) => m.title)
    const doneMoves = plan.moves.filter((m) => m.done).map((m) => m.title)
    upsertJournal(today, {
      actionsToday: doneMoves.join('\n'),
      actionsTomorrow: leftoverMoves.join('\n') || state.journal.find((j) => j.date === today)?.actionsTomorrow || '',
    })
    const tomorrow = shiftISO(today, 1)
    if (leftoverMoves.length) {
      upsertDayPlan(tomorrow, {
        date: tomorrow,
        mission: plan.mission,
        obstacle: plan.obstacle,
        ifThen: plan.ifThen,
        moves: leftoverMoves.map((title) => ({ id: uid(), title, done: false })),
      })
    }
    savePlan({ shutdownAt: new Date().toISOString() })
  }

  const fillSuggested = () => {
    if (plan.moves.length) return
    savePlan({ moves: suggestedMoves(state, today).map((title) => ({ id: uid(), title, done: false })) })
  }

  const timedToday = events.filter((e) => e.start && !e.allDay)
  const openMoves = plan.moves.filter((m) => !m.done)
  const finishedMoves = plan.moves.filter((m) => m.done)
  const needsClock = unscheduledMoves(plan, timedToday)
  const nowMoveBlock = openMove ? eventForMove(openMove, timedToday) : undefined

  const blockMove = (move: DayMove) => {
    if (closed || move.done) return
    const existing = eventForMove(move, timedToday)
    if (existing) {
      patchMove(move.id, { eventId: existing.id })
      return
    }
    const slot = nextFreeSlot(timedToday, clock, 60)
    const eventId = addEvent({
      title: move.title,
      date: today,
      start: slot.start,
      end: slot.end,
      allDay: false,
    })
    if (move.taskId) {
      updateTask(move.taskId, { due: today, dueTime: slot.start, eventId })
      patchMove(move.id, { eventId })
    } else {
      const taskId = addTask(
        { title: move.title, due: today, dueTime: slot.start, eventId, listId: 'calendar' },
        { calendar: true },
      )
      patchMove(move.id, { eventId, taskId })
    }
  }

  return (
    <div className="board board-os">
      <header className="board-head hud-frame">
        <div>
          <p className="sepho-sys">
            {gcal.connected ? 'Calendar linked' : 'Local calendar'}
            {' · '}
            {closed ? 'Day closed' : highIq ? 'High-IQ window' : 'Open'}
            {' · '}
            {timer.running ? 'Focusing' : 'Focus idle'}
          </p>
          <div className="board-head-main">
            <span className="today-num">{date.getDate()}</span>
            <div>
              <p className="today-dow">{formatBoardDate(date)}</p>
              <p className="board-hello">{sephoHello(state.settings.name)}</p>
            </div>
          </div>
        </div>
        <div className="board-readouts">
          <DayClock compact />
          <button className="today-focus hud-frame" onClick={() => go('focus')}>
            <span className="kicker">{timer.running ? 'Focusing' : 'Focus'}</span>
            <b>{timer.running ? formatRemain(timer.remaining) : 'Idle'}</b>
          </button>
          {plan.moves.length ? (
            <p className="board-progress" aria-label={`${finishedMoves.length} of ${MAX_MOVES} moves done`}>
              {Array.from({ length: MAX_MOVES }, (_, i) => (
                <span key={i} data-on={plan.moves[i]?.done ? 'true' : undefined} />
              ))}
              <span className="board-progress-n">
                {finishedMoves.length}/{MAX_MOVES}
              </span>
            </p>
          ) : null}
        </div>
        {highIq && !closed ? (
          <p className="board-iq">
            High-IQ window. Mission, type-1 decisions, and the first move — until {formatTime(hhmmFromMinutes(iqEnd))}.
          </p>
        ) : null}
      </header>

      <section className={`board-morning hud-frame${launched ? ' is-launched' : ''}`}>
        <p className="board-label">{launchSettled ? 'Morning launch · done' : launched ? 'Morning launch · systems' : 'Morning launch'}</p>
        <MorningRoutine date={today} compact />
        {habits.length > 0 ? (
          <ul className="today-rituals board-systems">
            {habits.map((h) => {
              const on = habitDone(h, state.habitLogs, today)
              return (
                <li key={h.id}>
                  <Check on={on} onClick={() => setHabitCount(h.id, today, on ? 0 : h.target)} label={h.name} />
                  <span className={on ? 'muted' : undefined}>{h.name}</span>
                </li>
              )
            })}
          </ul>
        ) : null}
      </section>

      <section className="board-mission hud-frame">
        <label className="board-mission-line">
          <span className="board-label">Mission</span>
          {closed ? (
            <p className="now-star">{plan.mission || 'Day closed.'}</p>
          ) : (
            <input
              className="input"
              value={plan.mission}
              onChange={(e) => savePlan({ mission: e.target.value })}
              placeholder="If this day works, what is true tonight?"
            />
          )}
        </label>
        <label className="board-mission-line is-obstacle">
          <span className="board-label">Obstacle</span>
          {closed ? (
            <p className="muted">{plan.obstacle || 'None named.'}</p>
          ) : (
            <input
              className="input"
              value={plan.obstacle ?? ''}
              onChange={(e) => savePlan({ obstacle: e.target.value })}
              placeholder="What will stop this — name it, then plan around it"
            />
          )}
        </label>
        {(plan.obstacle?.trim() || plan.ifThen?.trim()) && (
          <label className="board-mission-line is-plan">
            <span className="board-label">Plan</span>
            {closed ? (
              <p className="muted">{plan.ifThen || 'No if-then written.'}</p>
            ) : (
              <input
                className="input"
                value={plan.ifThen ?? ''}
                onChange={(e) => savePlan({ ifThen: e.target.value })}
                placeholder="If that happens, then I will…"
              />
            )}
            {!closed && !plan.ifThen?.trim() ? <p className="muted">One if-then for the day.</p> : null}
          </label>
        )}
      </section>

      <section className="board-now hud-frame">
        <p className="board-label">{liveBlock ? 'Now // on the clock' : 'Now // first open move'}</p>
        {nowTitle ? (
          <>
            {nowTaskId ? <GoalContext taskId={nowTaskId} /> : null}
            <p className="now-star">★ {nowTitle}</p>
            {plan.ifThen?.trim() && !closed ? (
              <p className="muted">Plan: {plan.ifThen.trim()}</p>
            ) : plan.obstacle?.trim() && !closed ? (
              <p className="muted">Watch: {plan.obstacle.trim()}</p>
            ) : null}
            {liveBlock?.start ? (
              <p className="muted">
                {formatTime(liveBlock.start)}
                {liveBlock.end ? `–${formatTime(liveBlock.end)}` : ''}
              </p>
            ) : nowMoveBlock?.start ? (
              <p className="muted">
                {formatTime(nowMoveBlock.start)}
                {nowMoveBlock.end ? `–${formatTime(nowMoveBlock.end)}` : ''}
              </p>
            ) : null}
            {liveBlock?.end ? (
              <p className="now-clock">{blockRemain(minutesOf(liveBlock.end), clock)}</p>
            ) : timer.running ? (
              <p className="now-clock">{formatRemain(timer.remaining)}</p>
            ) : null}
            {openMove && !liveBlock && !closed ? (
              <label className="now-park">
                <span className="board-label">Park</span>
                <input
                  ref={resumeRef}
                  className="input"
                  value={openMove.resume ?? ''}
                  onChange={(e) => patchMove(openMove.id, { resume: e.target.value })}
                  placeholder="Next physical step if you leave this"
                />
              </label>
            ) : null}
            <div className="row">
              <button
                className="btn"
                onClick={() => {
                  if (nowTaskId) timer.setTaskId(nowTaskId)
                  if (timer.running) {
                    timer.pause()
                    if (openMove && !openMove.resume?.trim()) {
                      window.setTimeout(() => resumeRef.current?.focus(), 0)
                    }
                    return
                  }
                  timer.start()
                  go('focus')
                }}
              >
                {timer.running ? 'Pause' : 'Enter focus'}
              </button>
              <button
                className="btn-ghost"
                onClick={() => {
                  if (liveBlock) {
                    if (nowTaskId) setCont({ taskId: nowTaskId })
                    return
                  }
                  if (openMove) finishMove(openMove)
                }}
                disabled={liveBlock ? !nowTaskId : !openMove}
              >
                Done
              </button>
              <button
                className="btn-ghost"
                onClick={() => nowTaskId && updateTask(nowTaskId, { blocked: !nowTask?.blocked })}
                disabled={!nowTaskId}
              >
                {nowTask?.blocked ? 'Unblock' : 'Blocked'}
              </button>
              {openMove && !liveBlock && !nowMoveBlock && !closed ? (
                <button className="btn-ghost" type="button" onClick={() => blockMove(openMove)}>
                  Put on clock
                </button>
              ) : null}
            </div>
          </>
        ) : (
          <p className="today-empty">
            {plan.moves.length
              ? 'Put the first move on the clock. A time is the start cue.'
              : 'Set three moves. The first undone one is Now unless a calendar block is live.'}
          </p>
        )}
      </section>

      <section className="board-clock hud-frame">
        <p className="board-label">Clock // the calendar is the plan</p>
        {events.filter((e) => e.start && !e.allDay).length === 0 ? (
          <p className="today-empty">
            No timed blocks.{' '}
            <button
              className="btn-ghost"
              type="button"
              onClick={() => {
                stashCalGap({ date: today, start: hhmmFromMinutes(roundDown5(clock)), end: upcoming?.start })
                go('calendar')
              }}
            >
              Block the next hour
            </button>
          </p>
        ) : (
          <ol className="exec-queue">
            {events
              .filter((e) => e.start && !e.allDay)
              .map((e) => {
                const start = minutesOf(e.start!)
                const end = e.end ? minutesOf(e.end) : start + 30
                const live = clock >= start && clock < end
                const done = Boolean(
                  state.tasks.find((t) => (t.eventId === e.id || (e.googleId && t.googleId === e.googleId)) && t.completed),
                )
                return (
                  <li key={e.id} className={done ? 'is-done' : live ? 'is-now' : ''}>
                    <span className="today-time">{formatTime(e.start!)}</span>
                    <span className="exec-mark">{done ? '✓' : live ? '★' : '○'}</span>
                    <span>{e.title}</span>
                  </li>
                )
              })}
          </ol>
        )}
      </section>

      <div className="board-stack">
      <section className="board-moves hud-frame">
        <p className="board-label">
          Three moves
          {plan.moves.length ? ` · ${finishedMoves.length}/${plan.moves.length} done` : ''}
        </p>
        {leftover.length ? (
          <div className="yesterday-roll">
            <p className="board-label">Unfinished yesterday</p>
            {leftover.map((row) => (
              <button
                key={row.key}
                className="board-line"
                type="button"
                onClick={() => {
                  if (row.taskId) {
                    const task = state.tasks.find((t) => t.id === row.taskId)
                    if (task) {
                      promote(task)
                      return
                    }
                  }
                  addMove(row.title, row.taskId)
                }}
              >
                {row.title} — add to today’s three
              </button>
            ))}
          </div>
        ) : null}
        <ol className="move-list">
          {plan.moves.map((m, i) => {
            const booked = eventForMove(m, timedToday)
            return (
              <li key={m.id} className={m.done ? 'is-done' : openMove?.id === m.id ? 'is-now' : ''}>
                <Check
                  on={m.done}
                  onClick={() => (m.done ? reopenMove(m) : finishMove(m))}
                  label={m.done ? `Undo ${m.title}` : m.title}
                />
                <span className="move-n">{i + 1}</span>
                <input
                  className="move-title"
                  value={m.title}
                  aria-label={`Move ${i + 1} title`}
                  onChange={(e) => patchMove(m.id, { title: e.target.value })}
                />
                {booked?.start ? (
                  <span className="move-when">{formatTime(booked.start)}</span>
                ) : m.done || closed ? null : (
                  <button className="btn-ghost" type="button" onClick={() => blockMove(m)}>
                    Put on clock
                  </button>
                )}
                <button className="btn-ghost move-drop" type="button" onClick={() => dropMove(m.id)} aria-label={`Remove ${m.title}`}>
                  ×
                </button>
              </li>
            )
          })}
        </ol>
        {needsClock.length > 0 && !closed ? (
          <p className="muted">A move without a time is a wish. Put each on the clock.</p>
        ) : null}
        {plan.moves.length < MAX_MOVES && !closed ? (
          <p className="muted">
            {plan.moves.length}/3.{' '}
            <button className="btn-ghost" type="button" onClick={fillSuggested}>
              Pull from critical path
            </button>
          </p>
        ) : null}
      </section>

      <section className="board-intake hud-frame">
        <p className="board-label">Inbox</p>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            capture()
          }}
        >
          <input className="input" value={quick} onChange={(e) => setQuick(e.target.value)} placeholder="Out of your head — Enter to capture" />
        </form>
        <div className="row capture-kinds">
          {(['inbox', 'move', 'decision', 'wait'] as CaptureKind[]).map((k) => (
            <button key={k} className="chip" data-on={kind === k} onClick={() => setKind(k)}>
              {k}
            </button>
          ))}
        </div>
        {kind === 'decision' ? (
          <div className="row">
            <button className="chip" data-on={door === 'two'} onClick={() => setDoor('two')}>
              Type 2 reversible
            </button>
            <button className="chip" data-on={door === 'one'} onClick={() => setDoor('one')}>
              Type 1 irreversible
            </button>
          </div>
        ) : null}
        {inbox.length === 0 ? (
          <p className="today-empty">Clear. New stuff lands here, not on the calendar.</p>
        ) : (
          inbox.slice(0, 8).map((t) => (
            <div key={t.id} className="inbox-row">
              <span>{t.title}</span>
              <button className="btn-ghost" type="button" onClick={() => promote(t)} disabled={plan.moves.length >= MAX_MOVES}>
                Make a move
              </button>
            </div>
          ))
        )}
      </section>
      </div>

      <aside className="board-command">
        <section className="hud-frame">
          <p className="board-label warn">Constraint</p>
          {attn.length === 0 && waiting.length === 0 ? (
            <p className="today-empty">No bottleneck on the board.</p>
          ) : (
            <>
              {attn.map((a) => (
                <button key={a.id} className="board-line" onClick={() => { location.hash = `#/projects/${a.projectId}` }}>
                  {a.title} — {a.detail}
                </button>
              ))}
              {waiting.map((t) => (
                <button
                  key={t.id}
                  className="board-wait"
                  onClick={() => {
                    if (t.projectId) location.hash = `#/projects/${t.projectId}`
                  }}
                >
                  <span>{t.person}</span>
                  <span className="muted">{t.title}</span>
                  <span
                    className="chip"
                    onClick={(e) => {
                      e.stopPropagation()
                      if (t.kind === 'wait') resolveWaiting(t.id)
                      else updateTask(t.id, { waitingOn: undefined, blocked: false })
                    }}
                  >
                    Received
                  </span>
                </button>
              ))}
            </>
          )}
        </section>

        <section className="hud-frame">
          <p className="board-label">Decisions // few, high quality</p>
          {decisions.length === 0 ? (
            <p className="today-empty">None open.</p>
          ) : (
            decisions.map((t) => (
              <button
                key={t.id}
                className="board-line"
                onClick={() => {
                  if ('projectId' in t && t.projectId && !('listId' in t)) location.hash = `#/projects/${t.projectId}`
                  else go('tasks')
                }}
              >
                {'door' in t && t.door === 'one' ? 'Type 1 · ' : 'Type 2 · '}
                {t.title}
                {'status' in t && t.status === 'pending' ? (
                  <span
                    className="chip"
                    onClick={(e) => {
                      e.stopPropagation()
                      resolveDecision(t.id, 'approved', 'Approved from Today')
                    }}
                  >
                    Approve
                  </span>
                ) : null}
              </button>
            ))
          )}
        </section>

        <section className="hud-frame board-sepho">
          <p className="board-label">Shutdown</p>
          {closed ? (
            <>
              <p className="board-brief">Day closed. Tomorrow already has the leftover moves. Sleep is the next cognitive session — leave the work.</p>
              <button className="btn-ghost" type="button" onClick={() => savePlan({ shutdownAt: '' })}>
                Reopen the day
              </button>
            </>
          ) : (
            <>
              <p className="board-brief">
                {finishedMoves.length
                  ? `Done: ${finishedMoves.map((m) => m.title).join(' · ')}`
                  : 'No move finished yet.'}
              </p>
              <p className="muted">
                {openMoves.length
                  ? `Tomorrow already gets: ${openMoves.map((m) => m.title).join(' · ')}`
                  : plan.moves.length
                    ? 'All three done. Evening is clear.'
                    : 'No moves set. Close only when the day is actually finished.'}
              </p>
              {inbox.length ? <p className="muted">{inbox.length} parked in inbox. They stay off the clock.</p> : null}
              <p className="muted">Protect sleep. Detach from the board after you close.</p>
              <button className="btn-ghost" type="button" onClick={shutdown}>
                Shutdown complete
              </button>
            </>
          )}
        </section>

        {weekClose ? (
          <section className="hud-frame">
            <p className="board-label">Weekly close</p>
            <p className="board-attn">
              {weekFocus} focused minutes · {state.projects.filter((p) => p.state === 'active').length} active projects · {inbox.length}{' '}
              inbox
            </p>
            <label className="week-aar">
              <span className="board-label">What moved</span>
              <textarea
                className="input"
                rows={2}
                value={plan.weekMoved ?? ''}
                onChange={(e) => savePlan({ weekMoved: e.target.value })}
                placeholder="Progress that actually happened"
              />
            </label>
            <label className="week-aar">
              <span className="board-label">What stalled</span>
              <textarea
                className="input"
                rows={2}
                value={plan.weekStalled ?? ''}
                onChange={(e) => savePlan({ weekStalled: e.target.value })}
                placeholder="Where the week got stuck"
              />
            </label>
            <label className="week-aar">
              <span className="board-label">What to cut</span>
              <textarea
                className="input"
                rows={2}
                value={plan.weekCut ?? ''}
                onChange={(e) => savePlan({ weekCut: e.target.value })}
                placeholder="Work that should leave Working on"
              />
            </label>
            <button className="btn-ghost" type="button" onClick={() => go('goals')}>
              Review north star
            </button>
            <button className="btn-ghost" type="button" onClick={() => go('projects')}>
              Review working on
            </button>
          </section>
        ) : null}
      </aside>

      {cont && state.tasks.find((t) => t.id === cont.taskId) ? (
        <Continuance
          task={state.tasks.find((t) => t.id === cont.taskId)!}
          onClose={() => setCont(null)}
          onCancel={() => {
            if (cont.moveId) {
              const move = plan.moves.find((m) => m.id === cont.moveId)
              if (move?.done) patchMove(move.id, { done: false })
            }
          }}
        />
      ) : null}
    </div>
  )
}

function GoalContext({ taskId }: { taskId: string }) {
  const { state } = useStore()
  const task = state.tasks.find((t) => t.id === taskId)
  const gid = linkedGoalId(state, taskId, task?.projectId)
  const goal = gid ? state.goals.find((g) => g.id === gid) : undefined
  const project = task?.projectId ? state.projects.find((p) => p.id === task.projectId) : undefined
  if (!goal && !project) return null
  return (
    <p className="muted">
      {goal ? `Goal: ${goal.title}` : null}
      {goal && project ? ' · ' : null}
      {project ? `Project: ${project.name}` : null}
    </p>
  )
}
