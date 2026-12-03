import { useEffect, useState } from 'react'

function msUntilMidnight(from = Date.now()) {
  const wall = new Date(from)
  const end = new Date(wall.getFullYear(), wall.getMonth(), wall.getDate() + 1).getTime()
  return Math.max(0, end - from)
}

function formatDayLeft(ms: number) {
  const h = Math.floor(ms / 3_600_000)
  const m = String(Math.floor((ms % 3_600_000) / 60_000)).padStart(2, '0')
  const s = String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')
  return { h, m, s }
}

export function DayClock({ compact }: { compact?: boolean }) {
  const [left, setLeft] = useState(() => msUntilMidnight())
  useEffect(() => {
    const tick = () => setLeft(msUntilMidnight())
    const id = window.setInterval(tick, 1000)
    return () => window.clearInterval(id)
  }, [])
  const t = formatDayLeft(left)
  const hours = left / 3_600_000
  const heat = hours < 1 ? 'is-critical' : hours < 6 ? 'is-hot' : ''
  if (compact) {
    return (
      <div className={`day-clock is-compact ${heat}`} title="Time remaining today">
        <b>
          {t.h}h {t.m}m
        </b>
      </div>
    )
  }
  return (
    <div className={`day-clock hud-frame ${heat}`}>
      <span className="kicker">Time remaining</span>
      <b>
        {t.h}h {t.m}m {t.s}s
      </b>
      <span className="kicker">Until midnight</span>
    </div>
  )
}
