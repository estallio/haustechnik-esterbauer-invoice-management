// Dev script for the mock model (no MISTRAL_API_KEY): a few hard-wired German commands, enough to click through the
// chat → read tool → UI tool flow. It is NOT an NLU – the real model does that.
import type { Script, ScriptContext } from './scripted-model.ts'

function findDeep(value: unknown, pick: (v: unknown) => boolean, out: unknown[] = []): unknown[] {
  if (pick(value)) out.push(value)
  if (Array.isArray(value)) for (const v of value) findDeep(v, pick, out)
  else if (value && typeof value === 'object') for (const v of Object.values(value)) findDeep(v, pick, out)
  return out
}

/** `{ id, name?/company? }` records of a customer search result. */
function customerIds(ctx: ScriptContext): string[] {
  const results = ctx.results.filter((r) => r.toolName === 'search_customers')
  return results.flatMap((r) => {
    const parsed = tryJson(r.text)
    const source = (parsed ?? (r.value as { structuredContent?: unknown } | undefined)?.structuredContent ?? r.value) as unknown
    const first = findDeep(source, (v) => Array.isArray(v) && v.length > 0 && typeof (v[0] as { id?: unknown })?.id === 'string')[0] as
      | { id: string }[]
      | undefined
    const id = first?.[0]?.id
    if (id) return [id]
    const fromText = /\[?(?:id|ID)[:=]\s*([\w-]+)/.exec(r.text)?.[1]
    return fromText ? [fromText] : []
  })
}

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

const year = () => new Date().getFullYear()

export const devScript: Script = (ctx) => {
  const text = ctx.userText.toLowerCase()
  const done = ctx.calledTools.length

  const nebeneinander = /^(?:öffne|oeffne|zeig)\s+(.+?)\s+und\s+(.+?)\s+(?:nebeneinander|zusammen)/i.exec(ctx.userText.trim())
  if (nebeneinander) {
    const names = [nebeneinander[1]!, nebeneinander[2]!]
    const ids = customerIds(ctx)
    if (ctx.results.length < 2) return { toolCalls: names.map((q) => ({ toolName: 'search_customers', input: { q } })) }
    if (!ctx.calledTools.includes('open_tabs') && ids.length >= 2) {
      return { toolCalls: [{ toolName: 'open_tabs', input: { targets: ids.map((id) => ({ page: 'customer', id })), layout: 'split' } }] }
    }
    return { text: ids.length >= 2 ? `Ich habe ${names[0]} und ${names[1]} nebeneinander geöffnet.` : 'Ich habe nicht beide Kunden eindeutig gefunden.' }
  }

  // An action (runs in the browser as the user): „Leg einen neuen Kunden Max Muster an“.
  const kunde = /^(?:leg|lege)\s+(?:einen\s+)?(?:neuen\s+)?kunden\s+(.+?)\s+an[.!]?$/i.exec(ctx.userText.trim())
  if (kunde) {
    if (!ctx.calledTools.includes('create_customer')) return { toolCalls: [{ toolName: 'create_customer', input: { name: kunde[1] } }] }
    const status = /"status":"(\w+)"/.exec(ctx.results.at(-1)?.text ?? '')?.[1]
    return { text: status === 'executed' ? `Kunde ${kunde[1]} ist angelegt.` : `Das hat nicht geklappt (${status ?? 'unbekannt'}).` }
  }

  if (/nummer/.test(text) && /(fehl|lücke|luecke)/.test(text)) {
    const y = Number(/\b(20\d\d)\b/.exec(text)?.[1] ?? year())
    if (done === 0) return { toolCalls: [{ toolName: 'find_number_gaps', input: { type: 'INVOICE', year: y } }] }
    const result = ctx.results.find((r) => r.toolName === 'find_number_gaps')
    return { text: `Das habe ich für ${y} gefunden:\n\n${result?.text ?? 'Keine Daten.'}` }
  }

  const offen = /offene[n]?\s+rechnung\w*\s+(?:von|für|fuer)\s+(.+?)[.?!]?$/i.exec(ctx.userText.trim())
  if (offen) {
    if (done === 0) return { toolCalls: [{ toolName: 'search_customers', input: { q: offen[1] } }] }
    const [id] = customerIds(ctx)
    if (id && !ctx.calledTools.includes('navigate')) {
      return { toolCalls: [{ toolName: 'navigate', input: { target: { page: 'documents', filter: { type: 'INVOICE', view: 'open-invoices', customerId: id } } } }] }
    }
    return { text: id ? `Ich habe die offenen Rechnungen von ${offen[1]} angezeigt.` : `Einen Kunden „${offen[1]}“ habe ich nicht gefunden.` }
  }

  if (/(kunde|baustelle|steht)/.test(text) && done === 0 && /\b(maier|berger|huber|gruber|wimmer)\b/i.test(ctx.userText)) {
    const q = /\b(maier|berger|huber|gruber|wimmer)\b/i.exec(ctx.userText)![1]!
    return { toolCalls: [{ toolName: 'search_customers', input: { q } }] }
  }
  if (ctx.results.length > 0) return { text: `Ergebnis:\n\n${ctx.results.map((r) => r.text).join('\n\n').slice(0, 1500)}` }

  return {
    text:
      'Ich laufe im Testmodus (kein Mistral-Schlüssel gesetzt) und verstehe nur wenige Befehle, zum Beispiel: „Welche Rechnungsnummern fehlen 2026?“, ' +
      '„Öffne Berger und Huber nebeneinander“, „Zeig mir die offenen Rechnungen von Huber“ oder „Leg einen neuen Kunden Max Muster an“.',
  }
}
