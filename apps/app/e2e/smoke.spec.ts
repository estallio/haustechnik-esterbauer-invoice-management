import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

const EMAIL = process.env.HTE_DEV_EMAIL || 'dev@example.at'
/** Fixed code of `dev:local`. */
const CODE = process.env.DEV_LOGIN_CODE || '123456'

test('login → list → document tab → customers', async ({ page }) => {
  const problems: string[] = []
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text())
  })
  page.on('pageerror', (e) => problems.push(e.message))

  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Anmelden' })).toBeVisible()
  await page.getByLabel('E-Mail').fill(EMAIL)
  await page.getByRole('button', { name: 'Code senden' }).click()
  await page.getByLabel('Code').fill(CODE)

  // Document list with seeded data
  await expect(page.getByRole('heading', { name: 'Angebote & Rechnungen' })).toBeVisible()
  const rows = page.locator('tr[data-doc-id]')
  await expect(rows.first()).toBeVisible()
  // The seeded offer (the editor test below adds more offers for Berger).
  const offerRow = rows.filter({ hasText: 'Angebot' }).filter({ hasText: 'Heizungstausch' }).filter({ hasText: 'Berger' }).first()
  await offerRow.click()
  await expect(page.getByRole('complementary', { name: 'Kontextbereich' })).toContainText('Prüfungen')

  // Open in a tab: read-only document with positions and totals
  await offerRow.dblclick()
  const tab = page.getByRole('tab', { name: /Angebot .* · Berger/ })
  await expect(tab).toHaveAttribute('aria-selected', 'true')
  await expect(page).toHaveURL(/\/belege\/[^/?]+/)
  await expect(page.getByRole('table', { name: 'Positionen' })).toContainText('Demontage und Entsorgung')
  await expect(page.getByText('Gesamt', { exact: true }).first()).toBeVisible()

  // Customers: list, selection, sites
  await page.getByRole('navigation', { name: 'Bereiche' }).getByRole('button', { name: 'Kunden', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Kunden' })).toBeVisible()
  await page.getByRole('option', { name: /Bäckerei Huber GmbH/ }).click()
  await expect(page.getByRole('heading', { name: 'Bäckerei Huber GmbH' })).toBeVisible()
  await page.getByRole('tab', { name: /Standorte/ }).click()
  await expect(page.getByText('Filiale Urfahr')).toBeVisible()

  // The document tab is still open
  await expect(tab).toBeVisible()

  // Hard UI rule: no pointer cursor anywhere
  const pointers = await page.evaluate(
    () => [...document.querySelectorAll('*')].filter((el) => getComputedStyle(el).cursor === 'pointer').length,
  )
  expect(pointers).toBe(0)
  expect(problems).toEqual([])
})

async function signIn(page: Page) {
  await page.goto('/login')
  await page.getByLabel('E-Mail').fill(EMAIL)
  await page.getByRole('button', { name: 'Code senden' }).click()
  await page.getByLabel('Code').fill(CODE)
  await expect(page.getByRole('heading', { name: 'Angebote & Rechnungen' })).toBeVisible()
}

const pdfOk = (path: RegExp) => (r: { url(): string; status(): number; headers(): Record<string, string> }) =>
  path.test(new URL(r.url()).pathname) && r.status() === 200 && (r.headers()['content-type'] ?? '').includes('application/pdf')

test('editor: offer with group, positions, alternative, discount → autosave → preview → invoice with alternative → issue', async ({
  page,
}) => {
  const problems: string[] = []
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text())
  })
  page.on('pageerror', (e) => problems.push(e.message))
  await signIn(page)

  // New offer opens in the editor
  await page.getByRole('button', { name: 'Neues Angebot', exact: true }).first().click()
  await expect(page).toHaveURL(/\/belege\/[^/?]+/)
  const offerId = new URL(page.url()).pathname.split('/').pop()!
  await page.getByRole('button', { name: /^Kunde:/ }).click()
  await page.getByPlaceholder('Name, Ort oder Kundennummer').fill('Berger')
  await page.getByRole('option', { name: /Berger/ }).first().click()
  const subject = `E2E Badsanierung ${Date.now()}`
  await page.getByLabel('Betreff').fill(subject)

  // Group with two positions
  const toolbar = page.getByRole('toolbar', { name: /Befehle für/ })
  await toolbar.getByRole('button', { name: /^Gruppe/ }).click()
  await page.keyboard.type('Bad und WC')
  const titles = page.getByLabel('Bezeichnung', { exact: true })
  await titles.last().click()
  await page.keyboard.type('Wand-WC spülrandlos')
  await page.keyboard.press('Escape')
  await page.getByLabel('Einzelpreis').last().fill('420')
  await page.keyboard.press('Control+Enter')
  await expect(titles).toHaveCount(2)
  await page.keyboard.type('Montage Sanitär')
  await page.keyboard.press('Escape')
  await page.getByLabel('Menge').last().fill('6')
  await page.getByLabel('Einheit').last().click()
  await page.getByRole('option', { name: 'Stunden' }).click()
  await page.getByLabel('Einzelpreis').last().fill('78')

  // Alternative to the first position, position discount, document discount
  await titles.first().click()
  await toolbar.getByRole('button', { name: 'Alternative' }).click()
  await page.keyboard.type('Dusch-WC mit Föhn')
  await page.getByLabel('Einzelpreis').nth(1).fill('1290')
  await page.getByLabel('Rabatt in Prozent').first().fill('10')
  await expect(page.getByText('statt 420,00')).toBeVisible()
  await page.getByRole('button', { name: 'Rabatt auf den Beleg' }).click()
  await page.getByRole('dialog').getByRole('button', { name: '5 %' }).click()
  await page.keyboard.press('Escape')
  // 420 × 0,9 + 6 × 78 = 846,00 − 5 % = 803,70 + 20 % = 964,44
  await expect(page.getByTestId('gross-total')).toHaveText('964,44\u00a0€')

  // Autosave (no explicit save) – the server has everything
  await expect(page.getByText(/^gespeichert \d\d:\d\d$/)).toBeVisible({ timeout: 10_000 })
  const saved = await page.evaluate(async (id) => (await (await fetch(`/api/documents/${id}`)).json()).document, offerId)
  expect(saved.subject).toBe(subject)
  expect(saved.discountPercent).toBe(5)
  expect(saved.items.map((i: { type: string }) => i.type)).toEqual(['GROUP', 'POSITION', 'POSITION'])
  expect(saved.items[1].alternatives).toHaveLength(1)
  expect(saved.totals.grossCents).toBe(96_444)

  // Live preview (PDF service)
  const preview = page.waitForResponse(pdfOk(/\/preview\.pdf$/))
  await page.getByRole('tab', { name: 'Vorschau' }).click()
  await preview
  await expect(page.getByText('Aktuell', { exact: true })).toBeVisible()
  await expect(page.locator('iframe[title="PDF-Vorschau"]')).toBeVisible()
  await page.getByRole('tab', { name: 'Details' }).click()

  // Offer → invoice with alternative A
  await page.getByRole('button', { name: 'Rechnung erstellen' }).click()
  await page.getByRole('radio', { name: /Alternative A: Dusch-WC/ }).check()
  await page.getByRole('dialog').getByRole('button', { name: 'Rechnung erstellen' }).click()
  await expect(page.getByRole('tab', { name: /Rechnung \(Entwurf\)/ })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByLabel('Bezeichnung', { exact: true }).first()).toHaveValue('Dusch-WC mit Föhn')
  await page.getByLabel('Leistungszeitraum').fill('01.12.2026 – 05.12.2026')

  // Issue: checks, number, frozen PDF
  await page.getByRole('button', { name: 'Rechnung ausstellen' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Prüfungen')).toBeVisible()
  await dialog.getByRole('button', { name: 'Rechnung ausstellen' }).click()
  await expect(dialog.getByRole('heading', { name: /Rechnung \d{4}-\d+ ausgestellt/ })).toBeVisible({ timeout: 30_000 })
  const pdfHref = await dialog.getByRole('link', { name: 'PDF öffnen' }).getAttribute('href')
  const pdf = await page.request.get(pdfHref!)
  expect(pdf.status()).toBe(200)
  expect(pdf.headers()['content-type']).toContain('application/pdf')
  await dialog.getByRole('button', { name: 'Schließen' }).last().click()
  // Issued → read-only (admins may edit anyway)
  await expect(page.getByRole('button', { name: 'Trotzdem bearbeiten' })).toBeVisible()

  const pointers = await page.evaluate(
    () => [...document.querySelectorAll('*')].filter((el) => getComputedStyle(el).cursor === 'pointer').length,
  )
  expect(pointers).toBe(0)
  expect(problems).toEqual([])
})
