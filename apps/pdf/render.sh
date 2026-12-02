#!/usr/bin/env bash
# Erzeugt immer beide Beispiel-PDFs der Vorlage: mit und ohne Gruppen.
# Nach jeder Änderung an templates/invoice-v2.typ ausführen und beide PDFs ansehen.
set -euo pipefail
cd "$(dirname "$0")/templates"
out=../out
mkdir -p "$out"
opts=(--ignore-system-fonts --font-path fonts --input company=company.example.json)
typst compile "${opts[@]}" --input data=sample-v2.json invoice-v2.typ "$out/rechnung-v2.pdf"
# ohne Gruppen: Rechnung an einen Firmenkunden (mit Betreff und UID des Empfängers)
typst compile "${opts[@]}" --input data=sample-v2-firmenkunde.json invoice-v2.typ "$out/rechnung-v2-ohne-gruppen.pdf"
echo "apps/pdf/out/rechnung-v2.pdf, apps/pdf/out/rechnung-v2-ohne-gruppen.pdf"
