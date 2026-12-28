// Invoice/offer layout v2 ("Variante I" from the design canvas).
// Single source of truth for the invoice/offer layout (used by apps/pdf and ./render.sh):
//   typst compile --ignore-system-fonts --font-path fonts \
//     --input data=sample-v2.json --input company=company.example.json \
//     invoice-v2.typ ../out/rechnung-v2.pdf
//
// Data: produced by `toTypstData` in packages/shared/src/typst.ts (schema `TypstDocumentDataSchema`).
// All money is precomputed by the shared calculation (`calculateDocumentTotals`) and passed as integer cents:
//   document:    totals.{positionsSumCents, documentDiscountCents, netCents, vatCents, grossCents}
//                totals.ungroupedCents (positions before the first group, only if there are groups and such positions)
//   group:       subtotalCents
//   position:    priceCents, listTotalCents, discountCents, lineTotalCents
//   alternative: same as position, plus letter ("A" … "Z", "AA") and differenceCents (vs. the discounted position)
// The template does no arithmetic on money; it only formats cents. The single exception is the page
// carry-over ("Übertrag"), which sums the already rounded lineTotalCents as integers (exact).
// Optional fields: preview (draft preview: prints "Entwurf"), document discount/validUntil/customerId/servicePeriod/
// subject, customer.uid, position/alternative discount (percent, shown as label only). Alternatives are shown but never counted.
//
// Measures come from the design boards (CSS px * 0.75 = pt).

#let doc = json(sys.inputs.at("data", default: "sample-v2.json"))
#let company = json(sys.inputs.at("company", default: "company.example.json"))

// ---------- colours ----------
#let ink = rgb("#1D2327")
#let grey = rgb("#555B60")
#let accent = rgb("#2E91AD")
#let accent-dark = rgb("#1F7A93")
#let rule = rgb("#D5DADD")
#let rule-light = rgb("#C9CED1")
#let rule-sum = rgb("#8A9499")
#let dash = rgb("#5F8794")
#let tint = rgb("#EDF5F8")

#let radius = 4.5pt // 6px
#let inset-x = 3.75pt // 5px cell padding
#let cols = (30pt, 1fr, 30pt, 49.5pt, 67.5pt, 69pt)

// ---------- formatting (de-AT) ----------
#let group-thousands(digits) = {
  let out = ""
  let n = digits.len()
  for (i, c) in digits.clusters().enumerate() {
    if i > 0 and calc.rem(n - i, 3) == 0 { out += "." }
    out += c
  }
  out
}
// integer cents -> "1.234,56 €" (integer arithmetic only)
#let money(cents, sign: false) = {
  assert(type(cents) == int, message: "money: expected integer cents, got " + repr(cents))
  let abs = calc.abs(cents)
  let euros = str(calc.quo(abs, 100))
  let rest = str(calc.rem(abs, 100))
  if rest.len() < 2 { rest = "0" + rest }
  let prefix = if cents < 0 { "−" } else if sign { "+" } else { "" }
  prefix + group-thousands(euros) + "," + rest + "\u{a0}€"
}
#let number(x) = {
  let rounded = calc.round(x, digits: 3)
  // group the digits of the absolute value; the sign goes in front (as in `money`)
  let parts = str(calc.abs(rounded)).split(".")
  if rounded < 0 { "−" }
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
// "4." (Nummerierung ohne Gruppen) -> "4" für Fließtext wie "zu Position 4"
#let pos-label(pos) = str(pos).trim(".", at: end)
#let join-de(items) = if items.len() <= 1 { items.join("") } else {
  items.slice(0, -1).join(", ") + " und " + items.last()
}

// ---------- amounts (precomputed in cents by @hte/shared, see header) ----------
#let pct(p) = p.at("discount", default: 0)
#let positions = doc.positions.filter(p => p.type == "POSITION")
#let doc-discount = doc.at("discount", default: 0)
#let totals = doc.totals

// preview of a draft (set by the API only for previews, never for issued PDFs)
#let is-preview = doc.at("preview", default: false)
#let is-offer = doc.type == "OFFER"
#let type-label = if is-offer { "Angebot" } else { "Rechnung" }
#let number-label = if is-offer { "Angebotsnummer" } else { "Rechnungsnummer" }
#let group-no(g) = g.pos.trim(".", at: end)

// ---------- text defaults ----------
// CSS line-height 1.35: a line box of 1.35em with the baseline where browsers put it
#set text(font: "Open Sans", size: 9.75pt, lang: "de", fill: ink, top-edge: 1.06em, bottom-edge: -0.29em)
// only Open Sans Semibold (600) and Exo Medium (500) are available in templates/fonts
#show strong: set text(weight: 600)
#set par(leading: 0pt, spacing: 0pt)
#set block(spacing: 0pt)
#let exo(body, weight: 500, size: 9.75pt, fill: ink) = text(font: "Exo", weight: weight, size: size, fill: fill, body)
#let small(body, fill: grey) = text(size: 8.25pt, fill: fill, body)
#let caps(body) = text(size: 7.9pt, weight: 700, tracking: 0.08em, fill: accent-dark, upper(body))
#let zt(body) = if body != "" {
  set par(leading: 0.07em)
  block(above: 0.75pt, text(size: 9pt, fill: grey, body))
}
// discreet mark behind the document title; sits on the title's line, so the layout is the same as without it
#let draft-mark(size) = if is-preview {
  h(0.8em)
  text(font: "Open Sans", size: size, weight: 400, fill: grey)[Entwurf]
}
#let inset-line(stroke: 0.75pt + rule) = pad(x: radius, line(length: 100%, stroke: stroke))

// ---------- page ----------
#let footer = {
  set text(size: 8.25pt, fill: rgb("#3B4248"))
  set par(leading: 0.1em)
  block(width: 100%, stroke: (top: 0.75pt + rule-light), inset: (top: 6pt), grid(
    columns: (1fr, 1fr, 1.3fr),
    column-gutter: 12pt,
    [#company.name \ #company.address \ #company.place],
    [#company.tel \ #company.email \ #company.website],
    grid(
      columns: (1fr, auto),
      [IBAN: #company.iban \ BIC: #company.bic \ UID: #company.uid],
      align(bottom, text(fill: grey, context [Seite #counter(page).display() von #counter(page).final().first()])),
    ),
  ))
}

#let running-header = context if here().page() > 1 {
  block(width: 100%, stroke: (bottom: 0.75pt + rule-light), inset: (bottom: 7.5pt), grid(
    columns: (1fr, auto),
    align: (left + bottom, right + bottom),
    {
      exo(size: 11.25pt)[#type-label #doc.documentId#draft-mark(8.25pt)]
      v(1.5pt)
      small(text(size: 9pt)[#doc.customer.name · #doc.date])
    },
    image("assets/logo.png", width: 127.5pt),
  ))
}

#let margins = (left: 48pt, right: 42pt, top: 93pt, bottom: 80pt)
// area for the content of one page (A4 minus margins)
#let body-width = 595.28pt - margins.left - margins.right
#let body-height = 841.89pt - margins.top - margins.bottom
// height of `body` at full text width (needs context)
#let height-of(body) = measure(width: body-width, body).height

// soft lower edge of the white area on page 1, ending at `y`
// beginnt leicht überlappend über dem Ende der weißen Fläche, damit keine Lücke (Strich) entsteht
#let soft-end(y) = place(top + left, dx: 48pt, dy: y - 6pt,
  rect(width: 505.28pt, height: 30pt, stroke: none,
    fill: gradient.linear((white, 0%), (white, 25%), (white.transparentize(100%), 100%), angle: 90deg)))

#set page(
  paper: "a4",
  margin: margins,
  header: running-header,
  header-ascent: 16pt,
  background: context {
    if here().page() == 1 {
      place(top + left, dy: 453.75pt, image("assets/background.png", width: 400pt))
      // weicher Auslauf unter der weißen Fläche, wenn die Tabelle auf der nächsten Seite weitergeht
      for e in query(<white-end>).filter(m => m.location().page() == 1) {
        soft-end(e.location().position().y)
      }
      // the same at the end of the text area when the summary or the closing text breaks here
      let starts = query(<white-break-start>).map(m => m.location().page())
      let ends = query(<white-break-end>).map(m => m.location().page())
      if starts.zip(ends).any(((from, to)) => from == 1 and to > 1) { soft-end(margins.top + body-height) }
      place(top + right, dx: -30pt, dy: 25.5pt, image("assets/logo.png", width: 217.5pt))
    }
    place(top + left, dx: 48pt, dy: 774pt, block(width: 504pt, footer))
  },
)

// ---------- first page head ----------
// The right column is as wide as its content, but at most `meta-max` (long free-text service periods wrap), so the
// address keeps its space. A date range (about 235pt) still fits on one line.
#let meta-max = 245pt
#let address-block = {
  block(stroke: (bottom: 0.75pt + rule-light), inset: (bottom: 1.5pt),
    text(size: 8.25pt, fill: rgb("#6B7378"), company.name + " · " + company.address + " · " + company.place))
  v(6pt)
  set text(size: 10.5pt)
  set par(leading: 0.1em)
  [#doc.customer.name \ #doc.customer.at("address", default: "")]
  // UID des Empfängers (nur Unternehmen; Pflicht bei Rechnungen über 10.000 € brutto)
  let customer-uid = doc.customer.at("uid", default: "")
  if customer-uid != "" { linebreak(); customer-uid }
}
#let meta-block = {
  let rows = ((number-label, strong(doc.documentId)), ("Datum", doc.date))
  // Kundennummer wird bewusst nicht gedruckt (keine Pflichtangabe)
  for (key, label) in (("validUntil", "Gültig bis"), ("servicePeriod", "Leistungszeitraum")) {
    let v = doc.at(key, default: "")
    if v != "" { rows.push((label, v)) }
  }
  grid(columns: (auto, auto), column-gutter: 18pt, row-gutter: 1.5pt, align: (left, right),
    ..rows.map(((k, v)) => (text(fill: grey, k), v)).flatten())
}
#v(24pt)
#context {
  let capped = measure(meta-block).width > meta-max
  grid(
    columns: (1fr, if capped { meta-max } else { auto }),
    column-gutter: if capped { 18pt } else { 0pt },
    address-block, meta-block,
  )
}
#v(39pt)
#exo(size: 22.5pt)[#type-label#draft-mark(9.75pt)]
#let headline = doc.at("headline", default: "")
#if headline != "" and headline != type-label {
  v(3pt)
  exo(weight: 400, size: 12.75pt, fill: accent-dark, headline)
}
// optionaler Betreff
#let subject = doc.at("subject", default: "")
#if subject != "" {
  v(9pt)
  text(weight: 600)[Betreff: #subject]
}
#if doc.at("headerText", default: "") != "" {
  v(12pt)
  set par(leading: 0.15em)
  doc.headerText
}
#v(12pt)

// ---------- weiße Fläche mit weichem Rand ----------
// Tabelle, Zusammenfassung und Schlusstext liegen auf Weiß; zu den Seiten hin läuft das Weiß
// über `fade-w` in die Hintergrundgrafik aus, damit kein harter Rahmen entsteht.
#let fade-w = 18pt
#let soft-white = gradient.linear(
  (white.transparentize(100%), 0%),
  (white, 3.4%),
  (white, 96.6%),
  (white.transparentize(100%), 100%),
)

// ---------- table pieces ----------
#let row(..cells, y: 3pt) = grid(columns: cols, inset: (x: inset-x, y: y), ..cells)
#let num(body) = align(right, body)

#let table-head = block(width: 100%, fill: accent, radius: radius, {
  set text(fill: white)
  row(
    num(exo([Pos.], fill: white)), exo([Bezeichnung], fill: white), grid.cell(colspan: 2, align(center, exo([Menge], fill: white))),
    num(exo([Einzelpreis], fill: white)), num(exo([Gesamt], fill: white)),
  )
})

#let carry-row(label, amount, plain: false) = row(
  [], grid.cell(colspan: 4, num(text(fill: grey, label))),
  num(if plain { strong(money(amount)) } else {
    block(width: 100%, inset: (top: 0pt), {
      place(top + left, dx: -inset-x, dy: -3pt, line(length: 100% + inset-x - radius + inset-x, stroke: 0.75pt + rule))
      strong(money(amount))
    })
  }),
)

#let group-head(g) = {
  v(12pt)
  row(y: 3pt,
    num(exo(weight: 700, size: 11.25pt, fill: accent-dark, group-no(g))),
    grid.cell(colspan: 5, exo(weight: 600, size: 11.25pt, fill: accent-dark, g.title)),
  )
  inset-line(stroke: 0.75pt + accent)
}

// price cells, with optional position discount
#let price-cells(p) = {
  let d = pct(p)
  if d == 0 {
    (num(money(p.priceCents)), num(money(p.lineTotalCents)))
  } else {
    (
      num[#money(p.priceCents) \ #text(size: 8.25pt, weight: 600, fill: accent-dark)[−#number(d) % Rabatt]],
      num[#strong(money(p.lineTotalCents)) \ #small[statt #money(p.listTotalCents)]],
    )
  }
}

// Rows and alternatives normally stay together on one page. Only what is higher than a page may break – otherwise
// Typst would cut it off. Available height = page minus the repeated table head and both carry-over rows.
#let row-max-height() = (
  body-height - height-of(table-head) - 2 * height-of(carry-row([Übertrag], 0)) - 6pt
)
#let too-high(body) = height-of(body) > row-max-height()

// alternatives: the dashed box starts at the "Bezeichnung" column (indented by the Pos. column)
#let alt-row(..cells, y: 2.25pt) = grid(columns: cols.slice(1), inset: (x: inset-x, y: y), ..cells)

#let alternative-box(a, parent, breakable: false) = {
  let diff = a.differenceCents
  // the outer block keeps the gap above the box with the box when it moves to the next page
  block(width: 100%, breakable: breakable, inset: (top: 2.25pt, left: cols.at(0)), block(width: 100%, radius: radius, fill: white, breakable: breakable,
    stroke: (paint: dash, thickness: 0.75pt, dash: "dashed"), inset: (y: 1.5pt), {
    alt-row(grid.cell(colspan: 5, grid(columns: (1fr, auto),
      caps[Alternative #a.letter zu Position #pos-label(parent.pos)],
      small(if diff >= 0 [Mehrpreis, nicht in der Summe] else [Minderpreis, nicht in der Summe]),
    )))
    let (ep, _) = price-cells(a)
    alt-row(
      [#a.title #zt(a.at("text", default: ""))],
      num(number(a.amount)), unit-text(a.unit, a.amount), ep,
      num(strong(money(diff, sign: true))),
    )
  }))
  v(3pt)
}

// needs context (measures the alternatives)
#let position-block(p, line-after: true) = {
  row(
    // the marker sits in the first line: a position that breaks counts on the page where its total is printed
    num([#metadata(p.lineTotalCents) <run>#p.pos]), [#p.title #zt(p.at("text", default: ""))],
    num(number(p.amount)), unit-text(p.unit, p.amount), ..price-cells(p),
  )
  for a in p.at("alternatives", default: ()) {
    alternative-box(a, p, breakable: too-high(alternative-box(a, p)))
  }
  if line-after { inset-line() }
}

#let group-sum(g, sum) = row(y: 2.25pt,
  [], grid.cell(colspan: 4, num(small(text(size: 9pt)[Summe #g.title]))),
  num({
    place(top + left, dx: -inset-x, dy: -2.25pt, line(length: 100% + 2 * inset-x - radius, stroke: 0.75pt + rule-sum))
    text(size: 9.4pt, weight: 600, money(sum))
  }),
)

// ---------- build rows: group head stays with its first position,
// the group subtotal with its last one ----------
#let groups = {
  let out = ()
  for p in doc.positions {
    if p.type == "GROUP" { out.push((group: p, items: ())) }
    else {
      if out.len() == 0 { out.push((group: none, items: ())) }
      out.last().items.push(p)
    }
  }
  out
}

// needs context (see `position-block`)
#let table-rows() = {
  let rows = ()
  for g in groups {
    let n = g.items.len()
    if n == 0 {
      if g.group != none { rows.push(group-head(g.group)) }
      continue
    }
    for (i, p) in g.items.enumerate() {
      let first = i == 0
      let last = i == n - 1
      let has-sum = g.group != none
      rows.push({
        // sticky: matters only if the row is allowed to break
        if first and g.group != none { block(width: 100%, sticky: true, group-head(g.group)) }
        position-block(p, line-after: not (last and has-sum))
        if last and has-sum { group-sum(g.group, g.group.subtotalCents) }
      })
    }
  }
  if rows.len() > 0 { rows.last() += [#metadata("table-end") <table-end>] }
  rows
}

// carry-over (Übertrag): sum of the (already rounded) position totals laid out on earlier pages,
// in integer cents, so it is exact
#let carry-until(page) = query(<run>).filter(m => m.location().page() <= page).map(m => m.value).sum(default: 0)

#context {
  let rows = table-rows().map(r => (body: r, breaks: too-high(r)))
  let any-breaks = rows.any(r => r.breaks)
  block(width: 100%, fill: soft-white, outset: (x: fade-w), breakable: true, above: 0pt, table(
    columns: (1fr,),
    inset: 0pt,
    stroke: none,
    table.header(repeat: true, table-head, context {
      let runs = query(<run>)
      let p = here().page()
      if runs.len() > 0 and p > runs.first().location().page() {
        carry-row([Übertrag von Seite #(p - 1)], carry-until(p - 1), plain: true)
        inset-line()
      }
    }),
    ..rows.map(r => table.cell(breakable: r.breaks, r.body)),
    table.footer(repeat: true, context {
      let p = here().page()
      if query(<table-end>).any(m => m.location().page() > p) {
        let runs = query(<run>)
        if runs.any(m => m.location().page() <= p) {
          v(4.5pt)
          carry-row([Übertrag auf Seite #(p + 1)], carry-until(p))
          // Typst breaks a row assuming that head and foot are as high on the next pages as on the row's first page.
          // The first page has no "Übertrag von Seite" in the head, so its height is reserved in the foot;
          // otherwise the foot of the next pages would run into the page footer.
          if any-breaks and p == runs.first().location().page() {
            v(height-of({ carry-row([Übertrag], 0, plain: true); inset-line() }))
          }
        }
        // Ende der weißen Fläche auf dieser Seite – dort setzt der Hintergrund einen weichen Auslauf
        [#metadata("white-end") <white-end>]
      }
    }),
  ))
}

// ---------- summary and totals ----------
#let real-groups = groups.filter(g => g.group != none)
#let discounted = positions.filter(p => pct(p) != 0).map(p => pos-label(p.pos))
#let reverse-charge = doc.at("reverseCharge", default: false)
#let with-alts = positions.filter(p => p.at("alternatives", default: ()).len() > 0).map(p => pos-label(p.pos))

// rows of the summary: positions before the first group (if any), then the groups
#let summary-rows = real-groups.map(g => (group-no(g.group), g.group.title, g.group.subtotalCents))
#if real-groups.len() > 0 and groups.first().group == none {
  summary-rows.insert(0, ([], [Positionen ohne Gruppe], totals.ungroupedCents))
}

#let group-summary = if real-groups.len() > 0 {
  v(24pt)
  block(width: 100%, sticky: true, stroke: (bottom: 0.75pt + accent), inset: (x: inset-x, bottom: 3pt),
    exo(weight: 600, size: 13.5pt, fill: accent-dark)[Zusammenfassung])
  for (i, (no, title, cents)) in summary-rows.enumerate() {
    let last = i == summary-rows.len() - 1
    // sticky: the totals never stand alone on a page
    block(width: 100%, breakable: false, sticky: last, {
      grid(columns: (30pt, 1fr, 105pt), inset: (x: inset-x, y: 3.75pt),
        num(exo(weight: 700, fill: accent-dark, no)), title, num(money(cents)))
      if not last { line(length: 100%, stroke: 0.75pt + rule) }
    })
  }
  if discounted.len() > 0 {
    block(sticky: true, inset: (x: inset-x, top: 1.5pt), small[Positionsrabatte (Position #join-de(discounted)) sind in den Gruppensummen bereits berücksichtigt.])
  }
}

#let totals-block = block(width: 100%, breakable: false, {
  v(9pt)
  let t-row(label, amount, ..args) = grid(columns: (1fr, auto), inset: (x: 0pt, y: 3pt), align(left, text(..args, label)), num(text(..args, amount)))
  align(right, block(width: 285pt, fill: tint, radius: 6pt, inset: (x: 9pt, top: 6pt, bottom: 7.5pt), {
    if doc-discount != 0 {
      t-row[Summe der Positionen][#money(totals.positionsSumCents)]
      t-row([abzüglich #number(doc-discount) % Rabatt], money(-totals.documentDiscountCents), fill: accent-dark, weight: 600)
      line(length: 100%, stroke: 0.75pt + rule-sum)
    }
    t-row[Nettobetrag][#money(totals.netCents)]
    if reverse-charge {
      t-row([Umsatzsteuer (Übergang der Steuerschuld)], money(totals.vatCents))
    } else {
      t-row([zuzüglich #number(doc.tax) % Umsatzsteuer], money(totals.vatCents))
    }
    v(4.5pt)
    line(length: 100%, stroke: 1.5pt + accent)
    v(2pt)
    grid(columns: (1fr, auto), align(left, exo(weight: 700, size: 14.25pt)[Gesamtbetrag]), exo(weight: 700, size: 14.25pt, money(totals.grossCents)))
  }))
  if reverse-charge {
    v(4.5pt)
    align(right, text(size: 9pt, weight: 600)[Übergang der Steuerschuld gemäß § 19 Abs. 1a UStG – \ die Umsatzsteuer ist vom Leistungsempfänger abzuführen.])
  }
  if with-alts.len() > 0 {
    v(4.5pt)
    align(right, small(text(size: 9pt)[
      Die Alternativen zu Position #join-de(with-alts) sind nicht im Gesamtbetrag enthalten#if doc-discount != 0 [; \ der Rabatt von #number(doc-discount) % gilt auch für gewählte Alternativen].
    ]))
  }
})

#let closing-text = if doc.at("footerText", default: "") != "" {
  block(width: 420pt, {
    set par(leading: 0.15em, spacing: 7.5pt)
    doc.footerText
  })
}

// weiß hinterlegt (wie die Tabelle), damit die Hintergrundgrafik Summen und Schlusstext nicht stört
#let white-block(..args) = block(width: 100%, fill: soft-white, outset: (x: fade-w), above: 0pt, ..args)
// start and end of a block that may break, for the soft edge on page 1 (see the page background)
#let mark-break(body) = [#metadata(none) <white-break-start>#body#metadata(none) <white-break-end>]
// Summary and closing text each stay together; only if one is higher than a page it may break
// (the group list between its rows, the totals box never).
#context {
  let summary = { group-summary; totals-block }
  let summary-breaks = height-of(summary) > body-height
  // sticky: keeps the closing text on the same page
  white-block(breakable: summary-breaks, sticky: not summary-breaks, if summary-breaks { mark-break(summary) } else { summary })
  if closing-text != none {
    let closing = white-block.with(inset: (top: 16.5pt, bottom: 6pt))
    if height-of(closing(closing-text)) > body-height {
      closing(breakable: true, mark-break(closing-text))
    } else {
      closing(breakable: false, closing-text)
    }
  }
}
// weicher Auslauf der weißen Fläche nach unten (Übergang zur Hintergrundgrafik)
// belegt keinen Platz (Höhe 0), damit der Auslauf nie einen Seitenumbruch auslöst
#block(width: 100%, height: 0pt, above: 0pt, place(top + left, dy: -6pt,
  rect(width: 100%, height: 28pt, stroke: none,
    fill: gradient.linear((white, 0%), (white, 20%), (white.transparentize(100%), 100%), angle: 90deg))))
