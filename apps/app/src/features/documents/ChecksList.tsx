import { AlertTriangle, Info, OctagonX } from 'lucide-react'
import type { Check } from '@/api/types'
import { cn } from '@/lib/utils'

const ORDER = { error: 0, warning: 1, info: 2 } as const

/** Checks of a document (errors block issuing; saving is never blocked). */
export function ChecksList({
  checks,
  compact = false,
  onSelect,
}: {
  checks: Check[]
  compact?: boolean
  /** Makes the checks clickable (jump to the field/row). */
  onSelect?: (check: Check) => void
}) {
  const sorted = [...checks].sort((a, b) => ORDER[a.severity] - ORDER[b.severity])
  if (sorted.length === 0) return <div className="say text-ok">Keine Hinweise – alles vollständig.</div>
  return (
    <ul className={cn('m-0 flex list-none flex-col gap-1.5 p-0', !compact && 'text-[12.5px]')} aria-label="Prüfungen">
      {sorted.map((check, index) => {
        const tone = cn(
          'flex w-full items-start gap-2 rounded-md border-0 px-2.5 py-1.5 text-left',
          check.severity === 'error' && 'bg-danger-soft text-danger',
          check.severity === 'warning' && 'bg-warn-soft text-warn',
          check.severity === 'info' && 'bg-info-soft text-info',
        )
        const content = (
          <>
            {check.severity === 'error' ? (
              <OctagonX className="mt-0.5 size-4 flex-none" aria-label="Fehler" />
            ) : check.severity === 'warning' ? (
              <AlertTriangle className="mt-0.5 size-4 flex-none" aria-label="Warnung" />
            ) : (
              <Info className="mt-0.5 size-4 flex-none" aria-label="Hinweis" />
            )}
            <span>{check.message}</span>
          </>
        )
        return (
          <li key={`${check.code}-${index}`}>
            {onSelect && check.path ? (
              <button type="button" className={cn(tone, 'hover:brightness-[.97]')} title="Zur Stelle springen" onClick={() => onSelect(check)}>
                {content}
              </button>
            ) : (
              <div className={tone}>{content}</div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

export function checksSummary(checks: Check[]): string {
  const errors = checks.filter((c) => c.severity === 'error').length
  const warnings = checks.filter((c) => c.severity === 'warning').length
  const parts = []
  if (errors) parts.push(`${errors} ${errors === 1 ? 'Fehler' : 'Fehler'}`)
  if (warnings) parts.push(`${warnings} ${warnings === 1 ? 'Warnung' : 'Warnungen'}`)
  return parts.length ? parts.join(' · ') : 'Keine Fehler oder Warnungen'
}
