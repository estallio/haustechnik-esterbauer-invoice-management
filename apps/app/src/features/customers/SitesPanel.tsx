// Sites (Standorte/Baustellen) of a customer: list, create, edit, delete.
import { MapPin, Pencil, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useSiteMutations, useSites } from '@/api/queries'
import type { Site } from '@/api/types'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { LoadError, loadFailed } from '@/components/LoadError'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'

type Editing = { site: Site | null } | null

export function SitesPanel({ customerId }: { customerId: string }) {
  const sites = useSites(customerId)
  const mutations = useSiteMutations(customerId)
  const [editing, setEditing] = useState<Editing>(null)
  const [deleting, setDeleting] = useState<Site | null>(null)
  const items = sites.data?.items ?? []

  return (
    <section aria-label="Standorte" className="flex max-w-[720px] flex-col gap-2.5">
      <div className="flex items-center">
        <span className="sec">Standorte</span>
        <span className="flex-1" />
        <Button size="sm" onClick={() => setEditing({ site: null })}>
          <Plus aria-hidden="true" />
          Standort
        </Button>
      </div>
      {items.map((site) => (
        <div key={site.id} className="site" data-flash-key={`site:${site.id}`}>
          <MapPin className="mt-0.5 size-4 flex-none text-ink-3" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="font-semibold">{site.name}</div>
            {site.address && <div className="text-[12.5px] whitespace-pre-line text-ink-3">{site.address}</div>}
            {site.notes && <div className="say whitespace-pre-line">{site.notes}</div>}
          </div>
          <Button variant="ghost" size="icon-sm" aria-label={`${site.name} bearbeiten`} onClick={() => setEditing({ site })}>
            <Pencil />
          </Button>
          <Button variant="destructive-ghost" size="icon-sm" aria-label={`${site.name} löschen`} onClick={() => setDeleting(site)}>
            <Trash2 />
          </Button>
        </div>
      ))}
      {sites.isLoading && <div className="say">Lädt …</div>}
      {loadFailed(sites) && <LoadError title="Die Standorte konnten nicht geladen werden." query={sites} />}
      {sites.data && items.length === 0 && <div className="say">Noch keine Standorte. Baustellen und Adressen hier anlegen.</div>}
      <div className="say">Beim Anlegen eines Belegs wird der Standort gewählt; der Beleg speichert eine Kopie der Adresse.</div>

      {editing && (
        <SiteDialog
          site={editing.site}
          pending={mutations.create.isPending || mutations.update.isPending}
          onClose={() => setEditing(null)}
          onSubmit={(input) => {
            const done = { onSuccess: () => setEditing(null) }
            if (editing.site) mutations.update.mutate({ siteId: editing.site.id, ...input }, done)
            else mutations.create.mutate(input, done)
          }}
        />
      )}
      <AlertDialog open={deleting !== null} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Standort löschen?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleting?.name} wird endgültig gelöscht. Belege behalten ihre Kopie der Adresse.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Abbrechen</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={(e) => {
                e.preventDefault()
                if (deleting) mutations.remove.mutate(deleting.id, { onSuccess: () => setDeleting(null) })
              }}
            >
              Löschen
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}

function SiteDialog({
  site,
  pending,
  onClose,
  onSubmit,
}: {
  site: Site | null
  pending: boolean
  onClose: () => void
  onSubmit: (input: { name: string; address: string; notes: string }) => void
}) {
  const [name, setName] = useState(site?.name ?? '')
  const [address, setAddress] = useState(site?.address ?? '')
  const [notes, setNotes] = useState(site?.notes ?? '')
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[480px]">
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (name.trim()) onSubmit({ name: name.trim(), address: address.trim(), notes })
          }}
        >
          <DialogHeader>
            <DialogTitle className="h text-lg">{site ? 'Standort bearbeiten' : 'Neuer Standort'}</DialogTitle>
            <DialogDescription>Baustelle oder Adresse des Kunden.</DialogDescription>
          </DialogHeader>
          <div className="fld">
            <label className="lbl" htmlFor="site-name">
              Bezeichnung
            </label>
            <Input
              id="site-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="z. B. Wohnanlage Lindenhof"
              autoFocus
            />
          </div>
          <div className="fld">
            <label className="lbl" htmlFor="site-address">
              Adresse
            </label>
            <Textarea id="site-address" rows={3} value={address} onChange={(e) => setAddress(e.target.value)} />
          </div>
          <div className="fld">
            <label className="lbl" htmlFor="site-notes">
              Notizen
            </label>
            <Textarea
              id="site-notes"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="z. B. Schlüssel beim Hausmeister"
            />
          </div>
          <DialogFooter>
            <Button type="button" onClick={onClose}>
              Abbrechen
            </Button>
            <Button type="submit" variant="primary" disabled={pending || !name.trim()}>
              Speichern
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
