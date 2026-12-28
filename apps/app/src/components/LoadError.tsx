// A list or record that could not be loaded: says so (instead of looking empty) and offers „Erneut versuchen“.
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/lib/errors'
import { cn } from '@/lib/utils'

/** The parts of a query result this needs (several queries can be combined into one). */
export interface LoadState {
  isError: boolean
  isFetching: boolean
  error: unknown
  refetch: () => unknown
}

/** Failed and nothing to show. A failed refresh keeps showing the data loaded before (plus the toast). */
export const loadFailed = (query: { isError: boolean; data: unknown }): boolean => query.isError && query.data === undefined

/** `title`: „Die Belege konnten nicht geladen werden.“ */
export function LoadError({ title, query, className }: { title: string; query: Omit<LoadState, 'isError'>; className?: string }) {
  return (
    <div role="alert" className={cn('flex flex-col items-start gap-2 py-2', className)}>
      <div>
        <div className="font-semibold">{title}</div>
        <div className="say">{errorMessage(query.error)}</div>
      </div>
      <Button size="sm" disabled={query.isFetching} onClick={() => void query.refetch()}>
        {query.isFetching ? 'Lädt …' : 'Erneut versuchen'}
      </Button>
    </div>
  )
}
