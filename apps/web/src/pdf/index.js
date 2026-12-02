import PDFDocument from 'pdfkit';
import dayjs from 'dayjs';
import _ from 'lodash-es';

import {
  BACKGROUND,
  DEFAULT_STYLE,
  FONTS,
  FONT_FILES,
  FOOTER,
  HEADER,
  IMAGES,
  PAGE_MARGINS,
  STYLES,
  FIRST_PAGE_MAX_HEIGHT,
  PAGE_MAX_HEIGHT,
  TABLE_HEADER,
  LINE_THICKNESS,
} from './constants';

import { INVOICE, GROUP, POSITION } from '../database/constants';

import { unitTranslationObjects } from '../utils/unitUtils';
import { downloadBlob, toSafeFileName } from '../utils/downloadUtils';

let actualPagePosition = 0;
let compareHeight = FIRST_PAGE_MAX_HEIGHT;

// pdfkit instance only used to measure text heights for the manual page-break logic
let kit = null;

// font name (e.g. 'openSansRegular') -> font file data (Uint8Array)
const fonts = {};

/**
 * Registers font data used for measuring. `fontData` maps file names
 * (e.g. 'OpenSans-Regular.ttf') to Uint8Array/ArrayBuffer.
 */
export function setFontData(fontData) {
  Object.entries(FONTS).forEach(([fontName, variants]) => {
    const data = fontData[variants.normal];
    if (data) {
      fonts[fontName] =
        data instanceof Uint8Array ? data : new Uint8Array(data);
    }
  });
  // the browser build of pdfkit ships no standard fonts, so use our own as default
  kit = new PDFDocument({ autoFirstPage: false, font: fonts.openSansRegular });
}

/**
 * Builds the pdfmake document definition for a (denormalized) document.
 * Fonts must have been registered with setFontData before.
 */
export function buildDocDefinition(doc) {
  if (!kit) {
    throw new Error('PDF fonts not loaded');
  }

  actualPagePosition = 0;
  compareHeight = FIRST_PAGE_MAX_HEIGHT;

  return {
    pageMargins: PAGE_MARGINS,
    defaultStyle: DEFAULT_STYLE,
    header: HEADER,
    footer: FOOTER,
    background: BACKGROUND,
    styles: STYLES,
    content: makePdfContent(doc),
    images: IMAGES,
    pageSize: 'A4',
  };
}

export const getPdfFileName = (doc) =>
  toSafeFileName(
    `${doc.type === INVOICE ? 'Rechnung' : 'Angebot'}_${doc.documentId}_${
      doc.customer.name
    }_${dayjs.unix(doc.date).format('DD.MM.YYYY')}.pdf`,
  );

let pdfMakePromise = null;

// lazy-loads pdfmake and the font files (keeps them out of the main bundle)
async function loadPdfMake() {
  if (!pdfMakePromise) {
    pdfMakePromise = (async () => {
      const { default: pdfMake } = await import('pdfmake/build/pdfmake');

      const entries = await Promise.all(
        Object.entries(FONT_FILES).map(async ([fileName, url]) => {
          const response = await fetch(url);
          return [fileName, new Uint8Array(await response.arrayBuffer())];
        }),
      );
      const fontData = Object.fromEntries(entries);

      setFontData(fontData);

      pdfMake.addVirtualFileSystem(
        Object.fromEntries(
          entries.map(([fileName, data]) => [
            fileName,
            {
              data: btoa(
                Array.from(data, (c) => String.fromCharCode(c)).join(''),
              ),
            },
          ]),
        ),
      );
      pdfMake.addFonts(FONTS);
      // fonts come from the virtual file system, images are data URLs
      pdfMake.setUrlAccessPolicy(() => false);

      return pdfMake;
    })().catch((error) => {
      pdfMakePromise = null;
      throw error;
    });
  }

  return pdfMakePromise;
}

export async function createPdfBlob(doc) {
  const pdfMake = await loadPdfMake();
  return pdfMake.createPdf(buildDocDefinition(doc)).getBlob();
}

export default async function createPDF(doc) {
  // open the window immediately (still inside the click's user activation),
  // otherwise popup blockers may stop it
  const win = window.open('', '_blank');

  try {
    const blob = await createPdfBlob(doc);

    if (win) {
      win.location.href = URL.createObjectURL(blob);
    } else {
      // popup blocked: fall back to a download with a proper file name
      downloadBlob(blob, getPdfFileName(doc));
    }

    return {};
  } catch (error) {
    console.error(error);
    win?.close();
    return { error: 'PDF-Erstellung fehlgeschlagen' };
  }
}

function makePdfContent(doc) {
  const content = [];

  content.push(getFormattedMetaData(doc));

  content.push(getFormattedHeadLine(doc));

  content.push(getFormattedHeaderText(doc));

  content.push(getFormattedDocument(doc));

  return content;
}

function getFormattedMetaData(doc) {
  const nameAndAddress = `${doc.customer.name}\n${
    doc.customer.address ? doc.customer.address : ''
  }`;

  // default case: max. 3 lines for address, if field is bigger we subtract
  // that value from the compareHeight of the first page
  // TODO: this could be done better in subtract compareHeight - two rows and add
  //  the height as with this implementation it has to be measured 2 times
  const defaultTwoLineText = `firstLine\nsecondLine`;
  const defaultTextHeight = measureTextHeight(null, null, defaultTwoLineText);
  const actualTextHeight = measureTextHeight(null, null, nameAndAddress);

  // TODO: we could also subtract this value from the topMargin of the title here
  //  because there is much space below the meta-fields
  if (actualTextHeight > defaultTextHeight) {
    compareHeight -= actualTextHeight - defaultTextHeight;
  }

  const date = `${dayjs.unix(doc.date).format('DD.MM.YYYY')}`;
  const invoiceOrOffer = _.isEmpty(doc.documentId)
    ? ''
    : doc.type === INVOICE
      ? 'RechnungsNr.:'
      : 'AngebotsNr.:';
  const id = `${doc.documentId}`;

  return makeMetaDataTable(nameAndAddress, date, invoiceOrOffer, id);
}

function makeMetaDataTable(nameAndAddress, date, invoiceOrOffer, id) {
  return {
    table: {
      headerRows: 0,
      widths: ['*', 90, 65],
      body: [
        [
          {
            text: nameAndAddress,
            rowSpan: 2,
          },
          {
            text: 'Datum:',
          },
          {
            text: date,
            style: 'right',
          },
        ],
        [
          '',
          {
            text: invoiceOrOffer,
          },
          {
            text: id,
            style: 'right',
          },
        ],
      ],
    },
    margin: [-2, 30, -2, 55],
    layout: {
      hLineWidth: () => 0,
      vLineWidth: () => 0,
      // if name and address should be left-padded
      // paddingLeft: (i) => (i === 0 ? 16 : 0),
    },
  };
}

function getFormattedHeadLine(doc) {
  const additionalHeightNeeded =
    20 +
    measureTextHeight(
      STYLES.header.font,
      STYLES.header.fontSize,
      doc.headline,
      515,
    );

  compareHeight -= additionalHeightNeeded;

  return {
    text: doc.headline,
    style: 'header',
  };
}

function getFormattedHeaderText(doc) {
  const additionalHeightNeeded =
    20 +
    measureTextHeight(
      STYLES.headerText.font,
      STYLES.headerText.fontSize,
      doc.headerText,
      515,
    );

  compareHeight -= additionalHeightNeeded;

  return {
    text: doc.headerText,
    margin: [0, 0, 0, 20],
  };
}

function getFormattedDocument(doc) {
  let entries = [];
  let resultingTable = [];

  let groups = _.filter(doc.positions, (position) => position.type === GROUP);
  const containsGroup = groups.length > 0;
  const hierarchy = containsGroup ? 'GROUPS' : 'POSITIONS';
  let positions = [];

  if (containsGroup) {
    groups = [];

    for (let i = 0; i < doc.positions.length; i++) {
      if (doc.positions[i].type === GROUP) {
        if (groups.length > 0) {
          groups[groups.length - 1].positions = positions;
        }

        groups.push({
          pos: doc.positions[i].pos,
          name: doc.positions[i].title,
        });

        positions = [];
      } else {
        positions.push(doc.positions[i]);
      }
    }

    if (groups.length > 0) {
      groups[groups.length - 1].positions = positions;
    }
  } else {
    positions = [];

    for (let i = 0; i < doc.positions.length; i++) {
      positions.push(doc.positions[i]);
    }
  }

  const mappedDoc = {
    ...doc,
    positions: {
      hierarchy,
      positions,
      groups,
    },
  };

  if (mappedDoc.positions.hierarchy === 'POSITIONS') {
    if (!_.isEmpty(mappedDoc.positions.positions)) {
      entries = formatEntries(flatPositions(mappedDoc.positions.positions));
      resultingTable = getFormattedPositionResultingTable(mappedDoc);
    }
  } else if (!_.isEmpty(mappedDoc.positions.groups)) {
    entries = formatEntries(flatGroups(mappedDoc.positions.groups));
    resultingTable = getFormattedGroupsResultingTable(mappedDoc);
  }

  const footerText = getFormattedFooterText(mappedDoc);

  return [...entries, ...resultingTable, ...footerText];
}

function flatGroups(groups) {
  const filledGroups = groups.map((group) => {
    return [
      {
        type: GROUP,
        ...group,
        height: measureGroupHeight(group),
      },
      ...flatPositions(group.positions),
    ];
  });

  return _.flatten(filledGroups);
}

function flatPositions(positions) {
  const filledPositions = positions.map((position) => {
    return [
      {
        type: POSITION,
        ...position,
        height: measurePositionHeight(position),
      },
    ];
  });

  return _.flatten(filledPositions);
}

function measureGroupHeight(group) {
  if (!group) {
    return 0;
  }

  return (
    measureTextHeight(STYLES.group.font, STYLES.group.fontSize, group.name) +
    1.5 +
    1.5 +
    LINE_THICKNESS
  );
}

function measurePositionHeight(position) {
  if (!position) {
    return 0;
  }

  let height =
    1 +
    measureTextHeight(
      STYLES.positionTitle.font,
      STYLES.positionTitle.fontSize,
      position.title,
    ) +
    measureTextHeight(
      STYLES.positionText.font,
      STYLES.positionText.fontSize,
      position.text,
    ) +
    1 +
    LINE_THICKNESS;

  _.forEach(position.alternatives, (alternative) => {
    height +=
      1 +
      measureTextHeight(
        STYLES.positionTitle.font,
        STYLES.positionTitle.fontSize,
        alternative.title,
      ) +
      measureTextHeight(
        STYLES.positionText.font,
        STYLES.positionText.fontSize,
        alternative.text,
      ) +
      1;

    height +=
      measureTextHeight(
        STYLES.alternativeText.font,
        STYLES.alternativeText.fontSize,
        'Alternativ zur vorherstehenden Position',
      ) +
      3 +
      2.5;
  });

  return height;
}

function measureTextHeight(font, size, text, width = 198) {
  if (!text) {
    return 0;
  }

  const tFont = font || DEFAULT_STYLE.font;
  const tSize = size || DEFAULT_STYLE.fontSize;

  kit.font(fonts[tFont], tSize);

  const lineHeight = kit.currentLineHeight();
  const lines = text.split(/\r\n|\r|\n/);

  let counter = 0;

  for (let j = 0; j < lines.length; j += 1) {
    const height = kit.heightOfString(lines[j], { width });

    counter += height === 0 ? 1 : height / lineHeight;
  }

  return counter * lineHeight;
}

function formatEntries(entries) {
  let formattedEntries = insertMinHeightNeeded(entries);

  formattedEntries = insertPageBreaks(formattedEntries);

  formattedEntries = insertPageHeaders(formattedEntries);

  formattedEntries = formattedEntries.map((entry) => formatEntry(entry));

  // _.last(_.last(formattedEntries)).layout.hLineWidth = (i, node) => i === node.table.body.length ? LINE_THICKNESS : 0;

  return formattedEntries;
}

function insertMinHeightNeeded(entries) {
  const formattedEntries = [];

  for (let i = 0; i < entries.length; i += 1) {
    switch (entries[i].type) {
      case GROUP:
        formattedEntries.push({
          ...entries[i],
          minHeightNeeded:
            entries[i].height +
            (entries[i].positions.length ? entries[i + 1].height : 0),
        });
        break;
      case POSITION:
        formattedEntries.push({
          ...entries[i],
          minHeightNeeded: entries[i].height,
        });
        break;
      default:
        formattedEntries.push({ ...entries[i] });
        break;
    }
  }

  return formattedEntries;
}

function insertPageBreaks(entries) {
  const formattedEntries = [];

  let firstOnPage = false;

  actualPagePosition = 0;

  // this is done somewhere else
  // compareHeight = FIRST_PAGE_MAX_HEIGHT;

  for (let i = 0; i < entries.length - 1; i += 1) {
    actualPagePosition += entries[i].height;

    if (actualPagePosition + entries[i + 1].minHeightNeeded > compareHeight) {
      actualPagePosition = 0;
      compareHeight = PAGE_MAX_HEIGHT;

      formattedEntries.push({
        ...entries[i],
        pageBreakAfter: true,
        firstOnPage,
      });
      firstOnPage = true;
    } else {
      formattedEntries.push({
        ...entries[i],
        pageBreakAfter: false,
        firstOnPage,
      });
      firstOnPage = false;
    }
  }

  actualPagePosition += _.last(entries).height;

  formattedEntries.push({
    ..._.last(entries),
    pageBreakAfter: false,
    firstOnPage,
  });

  return formattedEntries;
}

function insertPageHeaders(entries) {
  const formattedEntries = [];

  formattedEntries.push(generateTableHeader());

  _.forEach(entries, (entry) => {
    formattedEntries.push({ ...entry });

    if (entry.pageBreakAfter) {
      formattedEntries.push(generateTableHeader());
    }
  });

  return formattedEntries;
}

function formatEntry(entry) {
  switch (entry.type) {
    case GROUP:
      return formatGroup(entry);
    case POSITION:
      return formatPosition(entry);
    default:
      return { ...entry };
  }
}

function formatGroup(group) {
  let pageBreakAfter = [];
  if (group.pageBreakAfter) {
    pageBreakAfter = [
      {
        text: '',
        pageBreak: 'after',
      },
    ];
  }

  const groupHeader = {
    table: {
      widths: [30, 198, 40, 40, 75, 75],
      body: [
        [
          { text: group.pos, style: ['group', 'right'] },
          { text: group.name, style: 'group' },
          { text: '' },
          { text: '' },
          { text: '' },
          { text: '' },
        ],
      ],
    },
    layout: {
      hLineWidth: (i) => (i === 0 ? 0 : LINE_THICKNESS),
      vLineWidth: (i, node) =>
        i === 0 || i === node.table.widths.length ? LINE_THICKNESS : 0,
      hLineColor: () => '#AAAAAA',
      vLineColor: () => '#AAAAAA',
      paddingRight: (i) => (i === 2 ? 0.75 : 4),
      paddingLeft: (i) => (i === 3 ? 0.75 : 4),
      paddingTop: () => 1.5,
      paddingBottom: () => 1.5,
    },
  };

  return [groupHeader, ...pageBreakAfter];
}

function formatPosition(position) {
  let pageBreakAfter = [];
  if (position.pageBreakAfter) {
    pageBreakAfter = [
      {
        text: '',
        pageBreak: 'after',
      },
    ];
  }

  const positionRows = formatPositionRows(position);

  const alternativeRows = _.flatten(
    position.alternatives.map((alternative) =>
      formatAlternativeRows({ ...alternative, isAlternative: true }),
    ),
  );

  const elements = [...positionRows, ...alternativeRows];

  _.last(elements).layout.hLineWidth = (i, node) =>
    i === node.table.body.length ? LINE_THICKNESS : 0;

  return [...elements, ...pageBreakAfter];
}

function formatPositionRows(position) {
  const positionTextRow = position.text
    ? [formatPositionTextRow(position.text)]
    : [];

  return [formatPositionTitleRow(position), ...positionTextRow];
}

function formatAlternativeRows(alternative) {
  // required, as documents have 'pos', but it is too much on the on the printed sheet
  alternative.pos = '';

  return [getPositionAlternativeTextRow(), ...formatPositionRows(alternative)];
}

function getPositionAlternativeTextRow() {
  return {
    table: {
      widths: [30, 198, 40, 40, 75, 75],
      body: [
        [
          { text: '' },
          {
            text: 'Alternativ zur vorherstehenden Position',
            style: 'alternativeText',
          },
          { text: '' },
          { text: '' },
          { text: '' },
          { text: '' },
        ],
      ],
    },
    layout: {
      hLineWidth: () => 0,
      vLineWidth: (i, node) =>
        i === 0 || i === node.table.widths.length ? LINE_THICKNESS : 0,
      hLineColor: () => '#AAAAAA',
      vLineColor: () => '#AAAAAA',
      paddingRight: (i) => (i === 2 ? 0.75 : 4),
      paddingLeft: (i) => (i === 3 ? 0.75 : 4),
      paddingTop: () => 3,
      paddingBottom: () => 2.5,
    },
  };
}

const unitToText = (unit, amount) => {
  const unitObject = _.first(
    unitTranslationObjects.filter((u) => u.key === unit),
  );

  if (amount === 1 && !_.isEmpty(unitObject.singleUnitText)) {
    return unitObject.singleUnitText;
  }

  return unitObject.text;
};

function formatPositionTitleRow(position) {
  return {
    table: {
      widths: [30, 198, 40, 40, 75, 75],
      body: [
        [
          { text: position.pos, style: 'right' },
          { text: position.title, style: 'positionTitle' },
          {
            text: Number(position.amount).toLocaleString('de-DE'),
            style: 'right',
          },
          {
            text: unitToText(position.unit, Number(position.amount)),
            style: 'unit',
          },
          {
            text: Number(position.price).toLocaleString('de-DE', {
              style: 'currency',
              currency: 'EUR',
            }),
            style: 'right',
          },
          {
            text: position.isAlternative
              ? ''
              : Number(position.price * position.amount).toLocaleString(
                  'de-DE',
                  { style: 'currency', currency: 'EUR' },
                ),
            style: 'right',
          },
        ],
      ],
    },
    layout: {
      hLineWidth: (i) => /* i === 0 && !position.isAlternative ? 0 : */ 0,
      vLineWidth: (i, node) =>
        i === 0 || i === node.table.widths.length ? LINE_THICKNESS : 0,
      hLineColor: () => '#AAAAAA',
      vLineColor: () => '#AAAAAA',
      paddingRight: (i) => (i === 2 ? 3 : 4),
      paddingLeft: (i) => (i === 5 ? 1.75 : i === 3 ? 0.75 : 4),
      paddingTop: () => 1,
      paddingBottom: () => (position.text ? 0 : 1),
    },
  };
}

function formatPositionTextRow(positionText) {
  return {
    table: {
      widths: [30, 198, 40, 40, 75, 75],
      body: [
        [
          { text: '' },
          { text: positionText, style: 'positionText' },
          { text: '' },
          { text: '' },
          { text: '' },
          { text: '' },
        ],
      ],
    },
    layout: {
      hLineWidth: () => 0,
      vLineWidth: (i, node) =>
        i === 0 || i === node.table.widths.length ? LINE_THICKNESS : 0,
      hLineColor: () => '#AAAAAA',
      vLineColor: () => '#AAAAAA',
      paddingRight: (i) => (i === 2 ? 0.75 : 4),
      paddingLeft: (i) => (i === 3 ? 0.75 : 4),
      paddingTop: () => 0,
      paddingBottom: () => 1,
    },
  };
}

function getFormattedPositionResultingTable(doc) {
  const { positions } = doc.positions;

  let nettoTotal = 0;

  for (let i = 0; i < positions.length; i += 1) {
    nettoTotal += positions[i].price * positions[i].amount;
  }

  const additionalHeightNeeded =
    3 *
      (measureTextHeight(
        STYLES.positionTitle.font,
        STYLES.positionTitle.fontSize,
        'test',
      ) +
        2) +
    LINE_THICKNESS * 2;

  let pageBreak = [];

  actualPagePosition += additionalHeightNeeded;

  if (actualPagePosition > compareHeight) {
    pageBreak = [
      {
        text: '',
        pageBreak: 'after',
      },
      generateTableHeader(),
    ];

    actualPagePosition = additionalHeightNeeded;
  }

  return [...pageBreak, getFormattedSumTable(nettoTotal, doc.tax)];
}

function getFormattedFooterText(doc) {
  if (_.isEmpty(doc.footerText)) {
    // prevents a last empty page if it is only the padding-top that causes the page-break
    return [];
  }

  let pageBreak = [];

  const additionalHeightNeeded =
    20 +
    measureTextHeight(
      STYLES.footerText.font,
      STYLES.footerText.fontSize,
      doc.footerText,
      515,
    );

  actualPagePosition += additionalHeightNeeded;

  if (actualPagePosition > compareHeight) {
    pageBreak = [
      {
        text: '',
        pageBreak: 'after',
      },
    ];

    actualPagePosition = additionalHeightNeeded;
  }

  return [
    ...pageBreak,
    {
      text: doc.footerText,
      margin: [0, 20, 0, 0],
    },
  ];
}

function getFormattedSumTable(nettoTotal, tax) {
  const mwSt = nettoTotal * (tax / 100);
  const bruttoTotal = nettoTotal + mwSt;

  return {
    table: {
      headerRows: 0,
      widths: [300.5, 100, 75],
      body: [
        [
          {
            text: '',
          },
          {
            text: 'Nettobetrag',
            style: 'right',
          },
          {
            text: Number(nettoTotal).toLocaleString('de-DE', {
              style: 'currency',
              currency: 'EUR',
            }),
            style: 'right',
          },
        ],
        [
          {
            text: '',
          },
          {
            text: `${Number(tax).toLocaleString('de-DE')}% MwSt.`,
            style: 'right',
          },
          {
            text: Number(mwSt).toLocaleString('de-DE', {
              style: 'currency',
              currency: 'EUR',
            }),
            style: 'right',
          },
        ],
        [
          {
            text: '',
          },
          {
            text: 'Gesamtbetrag',
            style: 'right',
          },
          {
            text: Number(bruttoTotal).toLocaleString('de-DE', {
              style: 'currency',
              currency: 'EUR',
            }),
            style: 'right',
          },
        ],
      ],
    },
    layout: {
      hLineWidth: (i) => (i === 2 || i === 3 ? LINE_THICKNESS : 0),
      vLineWidth: (i, node) =>
        i === 0 || i === node.table.widths.length ? LINE_THICKNESS : 0,
      hLineColor: () => '#AAAAAA',
      vLineColor: () => '#AAAAAA',
      paddingTop: () => 1,
      paddingBottom: () => 1,
    },
  };
}

function getFormattedGroupsResultingTable(doc) {
  const { groups } = doc.positions;

  let nettoTotal = 0;
  const resultingTable = [];

  let additionalHeightNeeded =
    3 *
      (measureTextHeight(
        STYLES.positionTitle.font,
        STYLES.positionTitle.fontSize,
        'test',
      ) +
        2) +
    LINE_THICKNESS * 2;

  resultingTable.push(formatGroup({ pos: '', name: 'Zusammenfassung' }));
  additionalHeightNeeded +=
    measureTextHeight(
      STYLES.group.font,
      STYLES.group.fontSize,
      'Zusammenfassung',
    ) +
    1.5 +
    1.5 +
    LINE_THICKNESS;

  _.forEach(groups, (group) => {
    let groupNetto = 0;

    for (let i = 0; i < group.positions.length; i += 1) {
      groupNetto += group.positions[i].price * group.positions[i].amount;
    }

    resultingTable.push(renderGroupResultingRow(group, groupNetto));

    additionalHeightNeeded +=
      measureTextHeight(
        STYLES.positionTitle.font,
        STYLES.positionTitle.fontSize,
        group.name,
      ) +
      2 +
      LINE_THICKNESS;

    nettoTotal += groupNetto;
  });

  _.last(resultingTable).layout.hLineWidth = (i, node) =>
    i === node.table.body.length ? LINE_THICKNESS : 0;

  actualPagePosition += additionalHeightNeeded;

  let pageBreak = [];
  if (actualPagePosition > compareHeight) {
    pageBreak = [
      {
        text: '',
        pageBreak: 'after',
      },
      generateTableHeader(),
    ];

    actualPagePosition = additionalHeightNeeded;
  }

  return [
    ...pageBreak,
    ...resultingTable,
    getFormattedSumTable(nettoTotal, doc.tax),
  ];
}

function renderGroupResultingRow(group, netto) {
  return {
    table: {
      headerRows: 0,
      widths: [30, 198, 40, 40, 151.5],
      body: [
        [
          {
            text: '',
          },
          {
            text: group.name,
            style: 'positionTitle',
          },
          {
            text: '',
          },
          {
            text: '',
          },
          {
            text: Number(netto).toLocaleString('de-DE', {
              style: 'currency',
              currency: 'EUR',
            }),
            style: 'right',
          },
        ],
      ],
    },
    layout: {
      hLineWidth: (i, node) =>
        i === node.table.body.length ? LINE_THICKNESS : 0,
      vLineWidth: (i, node) =>
        i === 0 || i === node.table.widths.length ? LINE_THICKNESS : 0,
      hLineColor: () => '#AAAAAA',
      vLineColor: () => '#AAAAAA',
      paddingTop: () => 1,
      paddingBottom: () => 1,
    },
  };
}

function generateTableHeader() {
  return _.cloneDeep(TABLE_HEADER);
}
