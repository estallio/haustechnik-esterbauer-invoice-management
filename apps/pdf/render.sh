#!/usr/bin/env bash
# Erzeugt immer beide Beispiel-PDFs der Vorlage: mit und ohne Gruppen.
# Nach jeder Änderung an templates/invoice-v2.typ ausführen und beide PDFs ansehen.
set -euo pipefail
cd "$(dirname "$0")/templates"
out=../out
mkdir -p "$out"
opts=(--ignore-system-fonts --font-path fonts --input company=company.example.json)
typst compile "${opts[@]}" --input data=sample-v2.json invoice-v2.typ "$out/rechnung-v2.pdf"
typst compile "${opts[@]}" --input data=sample-v2-ohne-gruppen.json invoice-v2.typ "$out/rechnung-v2-ohne-gruppen.pdf"
# Firmenkunde: Rechnung ohne Gruppen mit Betreff und UID des Empfängers
typst compile "${opts[@]}" --input data=sample-v2-firmenkunde.json invoice-v2.typ "$out/rechnung-v2-firmenkunde.pdf"
echo "apps/pdf/out/rechnung-v2.pdf, apps/pdf/out/rechnung-v2-ohne-gruppen.pdf, apps/pdf/out/rechnung-v2-firmenkunde.pdf"
