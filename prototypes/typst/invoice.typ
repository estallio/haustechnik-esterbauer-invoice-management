// Prototype: invoice/offer layout in Typst.
// Data comes from a JSON file in the same shape as the app's documents.
//   typst compile --root ../.. --ignore-system-fonts --font-path ../../apps/pdf/templates/fonts \
//     --input data=sample.json --input company=../../apps/pdf/templates/company.example.json \
//     invoice.typ out/rechnung-typst.pdf
// (logo/background come from apps/pdf/templates/assets, hence --root)
// Page breaks, repeating table headers and "keep group header with first
// position" are handled by Typst itself – no manual height measuring.
//
// All measures mirror the pdfmake layout in src/pdf (index.js, constants.js);
// pdfmake units are PDF points, so the numbers carry over 1:1.

#let doc = json(sys.inputs.at("data", default: "sample.json"))
#let company = json(sys.inputs.at("company", default: "company.example.json"))

#let accent = rgb("#2E91AD")
#let line-color = rgb("#AAAAAA")
#let thin = 0.35pt // LINE_THICKNESS

// ---------- fonts ----------
// pdfmake stacks lines by the font's hhea ascender/descender without any gap.
// Open Sans: 2189 / -600 units per 2048 em; Exo: 1002 / -327 per 1000 em.
#let open-sans-edges = (top-edge: 1.06884765625em, bottom-edge: -0.29296875em)
#let exo-edges = (top-edge: 1.002em, bottom-edge: -0.327em)
#let exo(body, ..args) = text(font: "Exo", weight: 500, ..exo-edges, ..args, body)
#let group-text(body) = text(fill: accent, weight: 600, body) // openSansSemibold
#let light-text(body) = text(size: 10pt, weight: 300, body) // positionText
#let italic-text(body) = text(style: "italic", body) // alternativeText

// ---------- formatting helpers (de-AT) ----------
#let group-thousands(digits) = {
  let out = ""
  let n = digits.len()
  for (i, c) in digits.clusters().enumerate() {
    if i > 0 and calc.rem(n - i, 3) == 0 { out += "." }
    out += c
  }
  out
}
#let money(x) = {
  let cents = int(calc.round(calc.abs(x) * 100))
  let euros = str(calc.quo(cents, 100))
  let rest = str(calc.rem(cents, 100))
  if rest.len() < 2 { rest = "0" + rest }
  (if x < 0 { "-" } else { "" }) + group-thousands(euros) + "," + rest + "\u{a0}€"
}
#let number(x) = {
  let s = str(calc.round(x, digits: 3))
  let parts = s.split(".")
  group-thousands(parts.at(0)) + if parts.len() > 1 { "," + parts.at(1) } else { "" }
}
#let units = (
  HOURS: ("Stunden", "Stunde"), LITRES: ("Liter", none), METERS: ("Meter", none),
  PIECES: ("Stück", none), UNIT: ("Einheiten", "Einheit"), TOTAL: ("Gesamt", none),
  FLAT_RATE: ("Pauschal", none), SET: ("Sets", "Set"),
)
#let unit-text(unit, amount) = {
  let (many, one) = units.at(unit, default: (unit, none))
  if amount == 1 and one != none { one } else { many }
}

// ---------- page setup ----------
// PAGE_MARGINS [57, 110, 38, 100]; logo, background and footer are placed
// absolutely like pdfmake's header/background/footer.
#let footer-column(x, width, lines) = place(top + left, dx: x, dy: 741.89pt, block(width: width, {
  set text(size: 10pt)
  set par(leading: 0.3 * 1.36181640625em) // footerColumn lineHeight 1.3
  lines.join("\n")
}))

#set text(font: "Open Sans", size: 12pt, lang: "de", overhang: false, ..open-sans-edges)
#set par(leading: 0pt, spacing: 0pt, linebreaks: "simple")
#set block(spacing: 0pt)
#set page(
  paper: "a4",
  margin: (left: 57pt, top: 110pt, right: 38pt, bottom: 100pt),
  background: {
    place(top + left, dy: 454pt, image("/apps/pdf/templates/assets/background.png", width: 400pt))
    place(top + left, dx: 315.28pt, dy: 25pt, image("/apps/pdf/templates/assets/logo.png", width: 240pt))
    footer-column(57pt, 113pt, (company.name, company.address, company.place))
    footer-column(194pt, 171.28pt, (company.tel, company.email, company.website))
    footer-column(392.28pt, 165pt, ("IBAN: " + company.iban, "BIC: " + company.bic, "UID: " + company.uid))
  },
)

// ---------- meta data (table with margin [-2, 30, -2, 55]) ----------
#v(30pt)
#pad(x: -2pt, grid(
  columns: (1fr, 98pt, 73pt),
  inset: (x: 4pt, y: 2pt),
  grid.cell(rowspan: 2, doc.customer.name + "\n" + doc.customer.at("address", default: "")),
  [Datum:], align(right, doc.date),
  if doc.documentId != "" { if doc.type == "INVOICE" [RechnungsNr.:] else [AngebotsNr.:] },
  align(right, doc.documentId),
))
#v(55pt)

// ---------- headline (style header: Exo 22pt, margin [0, 10, 0, 10]) ----------
#v(10pt)
#exo(size: 22pt, doc.headline)
#v(10pt)

// ---------- header text (margin bottom 20) ----------
#if doc.headerText != "" { par(doc.headerText) }
#v(20pt)

// ---------- table building blocks ----------
// Every pdfmake row is its own small table with 0.35pt outer vertical lines at
// x = 57…57.35 and 556.85…557.2, horizontal lines take 0.35pt of height and
// span 57…557.2. Content area is 57.35…556.85 (499.5pt).
#let framed(body) = pad(left: 0.175pt, block(
  width: 499.85pt,
  stroke: (x: thin + line-color),
  inset: (x: 0.175pt),
  body,
))
#let hline = pad(x: -0.35pt, block(width: 100%, height: thin, fill: line-color))

// a pdfmake table row: column widths include left/right paddings
#let row(widths, lefts, rights, top, bottom, ..cells) = grid(
  columns: widths,
  inset: (x, y) => (left: lefts.at(x), right: rights.at(x), top: top, bottom: bottom),
  ..cells,
)

// widths [30, 198, 40, 40, 75, 75] + paddings
#let title-row(p, alternative: false) = row(
  (38pt, 206pt, 47pt, 44.75pt, 83pt, 80.75pt),
  (4pt, 4pt, 4pt, 0.75pt, 4pt, 1.75pt),
  (4pt, 4pt, 3pt, 4pt, 4pt, 4pt),
  1pt, if p.at("text", default: "") != "" { 0pt } else { 1pt },
  align(right, if alternative { "" } else { p.pos }),
  p.title,
  align(right, number(p.amount)),
  box(width: 70pt, unit-text(p.unit, p.amount)), // style unit: margin right -30
  align(right, money(p.price)),
  align(right, if alternative { "" } else { money(p.price * p.amount) }),
)
// rows that only use the first two columns (group, position text, "Alternativ …")
#let side-row(top, bottom, pos, body) = row(
  (38pt, 206pt, 1fr), (4pt, 4pt, 0pt), (4pt, 4pt, 0pt), top, bottom,
  align(right, pos), body, [],
)

#let position-rows(p, alternative: false) = {
  title-row(p, alternative: alternative)
  if p.at("text", default: "") != "" { side-row(0pt, 1pt, [], light-text(p.text)) }
}

#let group-row(pos, title) = {
  side-row(1.5pt, 1.5pt, group-text(pos), group-text(title))
  hline
}

#let position-block(p) = {
  position-rows(p)
  for a in p.at("alternatives", default: ()) {
    side-row(3pt, 2.5pt, [], italic-text[Alternativ zur vorherstehenden Position])
    position-rows(a, alternative: true)
  }
  hline
}

// bundle every group header with its first position so they never get separated
#let blocks = {
  let out = ()
  let pending-group = none
  for p in doc.positions {
    if p.type == "GROUP" { pending-group = p } else {
      out.push((group: pending-group, position: p))
      pending-group = none
    }
  }
  if pending-group != none { out.push((group: pending-group, position: none)) }
  out
}

// ---------- sums ----------
#let net-of(ps) = ps.filter(p => p.type == "POSITION").map(p => p.price * p.amount).sum(default: 0)
#let net = net-of(doc.positions)
#let tax = net * doc.tax / 100

#let summary = {
  let groups = doc.positions.filter(p => p.type == "GROUP")
  if groups.len() > 0 {
    // group summary: "Zusammenfassung" as group row, then one row per group
    group-row([], [Zusammenfassung])
    let totals = ()
    for p in doc.positions {
      if p.type == "GROUP" { totals.push((title: p.title, sum: 0)) } else if totals.len() > 0 {
        totals.last().sum += p.price * p.amount
      }
    }
    for t in totals {
      // widths [30, 198, 40, 40, 151.5], default paddings 4, top/bottom 1
      row((38pt, 206pt, 48pt, 48pt, 159.5pt), (4pt,) * 5, (4pt,) * 5, 1pt, 1pt,
        [], t.title, [], [], align(right, money(t.sum)))
      hline
    }
  }
  // sum table: widths [300.5, 100, 75], lines above and below the gross total
  let sum-row(label, value) = row((308.5pt, 108pt, 83pt), (4pt,) * 3, (4pt,) * 3, 1pt, 1pt,
    [], align(right, label), align(right, value))
  sum-row[Nettobetrag][#money(net)]
  sum-row[#number(doc.tax)% MwSt.][#money(tax)]
  hline
  sum-row[Gesamtbetrag][#money(net + tax)]
  hline
}

// ---------- positions table ----------
// TABLE_HEADER: widths [30, *, 52, 75, 75], paddings 4/2, vLineWidth -0.15 →
// the blue bar spans 56.85…557.45 and is 19.95pt high.
#let table-header = pad(left: -0.15pt, right: -0.15pt, block(
  width: 100%,
  fill: accent,
  grid(
    columns: (37.85pt, 237.03pt, 59.85pt, 83pt, 1fr),
    inset: (x: 4pt, y: 2pt),
    ..([Pos.], [Bezeichnung], [Menge]).map(c => exo(fill: white, c)),
    ..([Einzelpreis], [Gesamt]).map(c => align(right, exo(fill: white, c))),
  ),
))

#table(
  columns: (100%,),
  inset: 0pt,
  stroke: none,
  table.header(repeat: true, table-header),
  ..blocks.map(b => table.cell(breakable: false, framed({
    if b.group != none { group-row(b.group.pos, b.group.title) }
    if b.position != none { position-block(b.position) }
  }))),
  // summary and sums stay together; on a new page the table header repeats
  table.cell(breakable: false, framed(summary)),
)

// ---------- footer text (margin top 20) ----------
#if doc.footerText != "" {
  v(20pt)
  block(breakable: false, doc.footerText)
}
