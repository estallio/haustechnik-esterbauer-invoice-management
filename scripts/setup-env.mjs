#!/usr/bin/env node
/* global console */
// Legt die lokale `.env` aus `.env.example` an bzw. ergänzt sie – mit zufälligen Geheimnissen.
//
//   pnpm setup:env
//
// - Fehlt `.env`, wird sie aus `.env.example` erzeugt.
// - Platzhalter (`change-me…`) für POSTGRES_PASSWORD und BETTER_AUTH_SECRET werden durch Zufallswerte ersetzt.
// - Bereits gesetzte Werte (z. B. MISTRAL_API_KEY) bleiben unverändert; Schlüssel, die in `.env` fehlen,
//   werden aus `.env.example` angehängt.
// - Es werden keine Werte ausgegeben, nur die Namen der geänderten Einträge.
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, chmodSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const examplePath = join(root, '.env.example')
const envPath = join(root, '.env')

const generators = {
  POSTGRES_PASSWORD: () => randomBytes(24).toString('base64url'),
  BETTER_AUTH_SECRET: () => randomBytes(48).toString('base64url'),
}
const isPlaceholder = (value) => value === '' || value.startsWith('change-me')

const parseLine = (line) => {
  const match = /^\s*([A-Z0-9_]+)\s*=(.*)$/.exec(line)
  return match ? { key: match[1], value: match[2].trim() } : null
}

const example = readFileSync(examplePath, 'utf8')
const created = !existsSync(envPath)
const lines = (created ? example : readFileSync(envPath, 'utf8')).split('\n')
const changed = []

// 1) Platzhalter durch Zufallswerte ersetzen
for (let i = 0; i < lines.length; i++) {
  const entry = parseLine(lines[i])
  if (!entry || !generators[entry.key] || !isPlaceholder(entry.value)) continue
  lines[i] = `${entry.key}=${generators[entry.key]()}`
  changed.push(entry.key)
}

// 2) aktive Schlüssel aus `.env.example`, die in `.env` ganz fehlen, anhängen
if (!created) {
  const present = new Set(lines.map(parseLine).filter(Boolean).map((e) => e.key))
  const missing = example
    .split('\n')
    .map(parseLine)
    .filter((e) => e && !present.has(e.key))
  if (missing.length > 0) {
    lines.push('', '# --- ergänzt von `pnpm setup:env` ---')
    for (const { key, value } of missing) {
      lines.push(`${key}=${generators[key] && isPlaceholder(value) ? generators[key]() : value}`)
      changed.push(key)
    }
  }
}

writeFileSync(envPath, lines.join('\n'))
try {
  chmodSync(envPath, 0o600)
} catch {
  // Windows: Dateirechte nicht setzbar – egal
}

console.log(created ? '.env angelegt.' : '.env geprüft.')
console.log(changed.length > 0 ? `Gesetzt/ergänzt: ${changed.join(', ')}` : 'Nichts zu ändern – alle Geheimnisse sind bereits gesetzt.')
const origin = lines.map(parseLine).find((e) => e?.key === 'PUBLIC_ORIGIN')
if (!origin?.value) console.log('Noch offen: PUBLIC_ORIGIN – die Adresse der App, z. B. https://app.example.com (für Docker Compose nötig).')
console.log('Hinweis: MISTRAL_API_KEY trägst du selbst ein (wird nie automatisch erzeugt).')
