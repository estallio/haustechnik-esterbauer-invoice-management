import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { LogOut, Search, Sparkles } from 'lucide-react'
import { useMe } from '@/api/queries'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { signOutSafely } from '@/features/auth/signOut'
import { cn } from '@/lib/utils'
import { useUi } from '@/workspace/ui'

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
export const shortcutLabel = isMac ? '⌘ K' : 'Strg K'

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '')).toUpperCase() || '?'
}

export function TopBar() {
  const me = useMe()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const setPaletteOpen = useUi((s) => s.setPaletteOpen)
  const contextOpen = useUi((s) => s.contextOpen)
  const contextTab = useUi((s) => s.contextTab)
  const setContextTab = useUi((s) => s.setContextTab)
  const setContextOpen = useUi((s) => s.setContextOpen)
  const assistantOn = contextOpen && contextTab === 'assistant'

  const logout = () => signOutSafely(queryClient, () => navigate({ to: '/login' }))

  return (
    <header className="flex h-12 flex-none items-center gap-3 border-b border-line bg-white pr-3.5 pl-4">
      <div className="flex w-[196px] items-center gap-[9px] font-heading text-[14.5px] font-semibold whitespace-nowrap max-[760px]:w-auto">
        <span className="mark" aria-hidden="true">
          E
        </span>
        <span className="max-[760px]:hidden">Haustechnik Esterbauer</span>
      </div>
      <button
        type="button"
        className="mx-auto flex h-8 max-w-[520px] min-w-0 flex-[0_1_520px] items-center gap-2 rounded-lg border border-line-2 bg-side px-2.5 text-left text-ink-3"
        onClick={() => setPaletteOpen(true)}
        aria-label="Suchen oder Befehl eingeben"
        aria-keyshortcuts={isMac ? 'Meta+K' : 'Control+K'}
      >
        <Search className="size-4 flex-none" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">Suchen oder Befehl eingeben</span>
        <span className="kb">{shortcutLabel}</span>
      </button>
      <Button
        variant="ghost"
        aria-pressed={assistantOn}
        className={cn(assistantOn && 'bg-brand-soft text-brand-deep hover:bg-brand-soft')}
        onClick={() => (assistantOn ? setContextOpen(false) : setContextTab('assistant'))}
      >
        <Sparkles aria-hidden="true" />
        <span className="max-[760px]:hidden">Assistent</span>
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className="av border-0" aria-label={`Benutzer: ${me.data?.name ?? ''}`}>
            {initials(me.data?.name ?? '')}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuLabel className="font-normal">
            <div className="font-semibold">{me.data?.name}</div>
            <div className="say">{me.data?.email}</div>
            <div className="say">{me.data?.role === 'admin' ? 'Administrator' : 'Benutzer'}</div>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void logout()}>
            <LogOut aria-hidden="true" />
            Abmelden
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  )
}
