import { expect, test } from '@playwright/test'

const EMAIL = process.env.HTE_DEV_EMAIL || 'dev@example.at'
const PASSWORD = process.env.HTE_DEV_PASSWORD || 'dev-passwort-123'

test('login → list → document tab → customers', async ({ page }) => {
  const problems: string[] = []
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text())
  })
  page.on('pageerror', (e) => problems.push(e.message))

  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Anmelden' })).toBeVisible()
  await page.getByLabel('E-Mail').fill(EMAIL)
  await page.getByLabel('Passwort').fill(PASSWORD)
  await page.getByRole('button', { name: 'Anmelden' }).click()

  // Document list with seeded data
  await expect(page.getByRole('heading', { name: 'Angebote & Rechnungen' })).toBeVisible()
  const rows = page.locator('tr[data-doc-id]')
  await expect(rows.first()).toBeVisible()
  const offerRow = rows.filter({ hasText: 'Angebot' }).filter({ hasText: 'Berger' }).first()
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
