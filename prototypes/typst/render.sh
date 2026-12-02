#!/usr/bin/env bash
# Erzeugt immer beide Beispiel-PDFs der neuen Vorlage: mit und ohne Gruppen.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p out
opts=(--ignore-system-fonts --font-path ../../apps/web/src/pdf/fonts --input company=company.example.json)
typst compile "${opts[@]}" --input data=sample-v2.json invoice-v2.typ out/rechnung-v2.pdf
typst compile "${opts[@]}" --input data=sample-v2-ohne-gruppen.json invoice-v2.typ out/rechnung-v2-ohne-gruppen.pdf
echo "out/rechnung-v2.pdf, out/rechnung-v2-ohne-gruppen.pdf"
