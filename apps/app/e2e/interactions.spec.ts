import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

const EMAIL = process.env.HTE_DEV_EMAIL || 'dev@example.at'
/** Fixed code of `dev:local`. */
const CODE = process.env.DEV_LOGIN_CODE || '123456'

async function signIn(page: Page) {
  await page.goto('/login')
  await page.getByLabel('E-Mail').fill(EMAIL)
  await page.getByRole('button', { name: 'Code senden' }).click()
  await page.getByLabel('Code').fill(CODE)
  await expect(page.getByRole('heading', { name: 'Angebote & Rechnungen' })).toBeVisible()
}

test('middle click opens a document in a background tab, like a browser', async ({ page, context }) => {
  await signIn(page)
  const row = page.locator('tr[data-doc-id]').first()
  await expect(row).toBeVisible()
  const pages = context.pages().length
  // the browser's auto-scroll would start on the middle button's mousedown – it is prevented
  await page.evaluate(() =>
    document.addEventListener('mousedown', (e) => ((window as unknown as { __md: boolean }).__md = e.defaultPrevented)),
  )
  await row.click({ button: 'middle' })
  expect(await page.evaluate(() => (window as unknown as { __md: boolean }).__md)).toBe(true)
  // a new workspace tab, the list stays in front, no browser tab
  const tabs = page.getByRole('tablist', { name: 'Geöffnete Bereiche' }).getByRole('tab')
  await expect(tabs).toHaveCount(2)
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'false')
  await expect(page.getByRole('heading', { name: 'Angebote & Rechnungen' })).toBeVisible()
  expect(context.pages()).toHaveLength(pages)
  // Ctrl/⌘ click on a navigation entry: the list opens in the list tab, the document tab stays in front
  await tabs.nth(1).click()
  await page
    .getByRole('navigation', { name: 'Bereiche' })
    .getByRole('button', { name: 'Kunden', exact: true })
    .click({ modifiers: ['ControlOrMeta'] })
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
  await expect(tabs.first()).toHaveText(/Kunden/)
})

test('narrow window: every section of the settings can be reached, typed text survives leaving the page', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 })
  await signIn(page)
  const nav = page.getByRole('navigation', { name: 'Bereiche' })
  await nav.getByRole('button', { name: 'Einstellungen' }).click()
  const sections = page.getByRole('navigation', { name: 'Einstellungsbereiche' })
  for (const name of ['Nummernkreise', 'Import', 'Lieferanten', 'Firma & Bank']) {
    await sections.getByRole('button', { name }).click()
    await expect(sections.getByRole('button', { name })).toHaveAttribute('aria-current', 'true')
  }
  const website = page.getByLabel('Website')
  await website.fill('ungespeichert.example')
  await nav.getByRole('button', { name: 'Kunden', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Kunden' })).toBeVisible()
  await nav.getByRole('button', { name: 'Einstellungen' }).click()
  await expect(website).toHaveValue('ungespeichert.example')
  await expect(page.getByRole('tab', { selected: true }).getByLabel('ungespeichert')).toBeVisible()
  await page.getByRole('button', { name: 'Verwerfen' }).click()
  await expect(website).not.toHaveValue('ungespeichert.example')
})

test('dragging a position: a steady drop line, nothing moves until the drop', async ({ page }) => {
  await signIn(page)
  const id = await page.evaluate(async () => {
    const customers = await (await fetch('/api/customers?limit=1')).json()
    const position = (title: string, alternatives = 0) => ({
      id: crypto.randomUUID(),
      type: 'POSITION',
      title,
      text: '',
      unit: 'PIECES',
      quantity: 1,
      unitPriceCents: 10_000,
      discountPercent: 0,
      alternatives: Array.from({ length: alternatives }, (_, i) => ({
        id: crypto.randomUUID(),
        title: `${title} – Alternative ${i + 1}`,
        text: '',
        unit: 'PIECES',
        quantity: 1,
        unitPriceCents: 12_000,
        discountPercent: 0,
      })),
    })
    const items = [
      { id: crypto.randomUUID(), type: 'GROUP', title: 'Erste' },
      position('DnD 1'),
      position('DnD 2', 1),
      position('DnD 3'),
      { id: crypto.randomUUID(), type: 'GROUP', title: 'Zweite' },
      position('DnD 4'),
    ]
    const response = await fetch('/api/documents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'OFFER', customerId: customers.items[0].id, subject: 'E2E Ziehen', items }),
    })
    return (await response.json()).document.id as string
  })
  await page.goto(`/belege/${id}`)
  const table = page.getByRole('table', { name: 'Positionen' })
  await expect(table).toBeVisible()

  // Record the drop line's target position and the rows' positions every frame.
  await page.evaluate(() => {
    const w = window as unknown as { __dnd: { line: string | null; rows: string }[] }
    w.__dnd = []
    const tick = () => {
      const t = document.querySelector('.items-table')!.getBoundingClientRect()
      const line = document.querySelector<HTMLElement>('.dropind')
      const rows = [...document.querySelectorAll('.items-table [role="row"]')]
        .map((r) => Math.round(r.getBoundingClientRect().top - t.top))
        .join(',')
      w.__dnd.push({ line: line ? line.style.transform : null, rows })
      requestAnimationFrame(tick)
    }
    tick()
  })
  const rowBox = async (title: string) =>
    (await table.locator('[role="row"]', { has: page.locator(`input[value="${title}"]`) }).boundingBox())!
  const grip = (await page.getByRole('button', { name: 'Position 1.1 verschieben (ziehen)' }).boundingBox())!
  const two = await rowBox('DnD 2')
  const three = await rowBox('DnD 3')
  const x = grip.x + grip.width / 2
  await page.mouse.move(x, grip.y + grip.height / 2)
  await page.mouse.down()
  await page.mouse.move(x, two.y + two.height * 0.75, { steps: 10 })
  await page.evaluate(() => ((window as unknown as { __dnd: unknown[] }).__dnd = []))
  // slowly across one row (1 px per step) and a resting hand around the switching point
  await page.mouse.move(x, three.y + three.height * 0.75, { steps: Math.round(three.y - two.y) })
  for (const dy of [-3, 3, -3, 3, -2, 2]) await page.mouse.move(x, three.y + three.height / 2 + dy + 8, { steps: 3 })
  await page.mouse.move(x, three.y + three.height * 0.75, { steps: 4 })
  const log = await page.evaluate(() => (window as unknown as { __dnd: { line: string | null; rows: string }[] }).__dnd)
  const lines = log.map((e) => e.line).filter((l, i, a) => i === 0 || l !== a[i - 1])
  expect(lines).toHaveLength(2) // after 2.x → after 3: one change, no wobble
  expect(new Set(log.map((e) => e.rows)).size).toBe(1) // nothing reflows while dragging
  await expect(page.locator('.insz .insl:visible')).toHaveCount(0)
  await page.mouse.up()
  const titles = table.getByLabel('Bezeichnung', { exact: true })
  await expect(titles).toHaveCount(4)
  expect(await titles.evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).toEqual(['DnD 2', 'DnD 3', 'DnD 1', 'DnD 4'])
})

test('assistant: its controls fit into the pane, and the app cannot be scrolled out of place', async ({ page }) => {
  await signIn(page)
  await page.getByRole('banner').getByRole('button', { name: /Assistent/ }).click()
  const pane = page.getByRole('complementary', { name: 'Kontextbereich' })
  const readAloud = pane.getByText('Vorlesen', { exact: true })
  await expect(readAloud).toBeVisible()
  const [paneBox, labelBox] = [(await pane.boundingBox())!, (await readAloud.boundingBox())!]
  expect(labelBox.x + labelBox.width).toBeLessThanOrEqual(paneBox.x + paneBox.width)

  // Whatever is too wide one day: focusing it must not move the whole app (it stayed shifted in the desktop app).
  const moved = await page.evaluate(() => {
    const host = document.querySelector('.as-ptt')!
    const wide = document.createElement('button')
    wide.style.cssText = 'flex: none; width: 60px; height: 20px; margin-left: 400px'
    host.append(wide)
    wide.focus()
    wide.scrollIntoView()
    const result = [document.documentElement, ...document.querySelectorAll('*')].filter((el) => el.contains(host) && el.scrollLeft !== 0).length
    wide.remove()
    return result
  })
  expect(moved).toBe(0)
})
