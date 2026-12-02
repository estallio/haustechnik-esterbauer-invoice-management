import backgroundImage from './images/background';
import logoImage from './images/logo';
import * as Footer from './texts/Footer';
import exoMediumUrl from './fonts/Exo/Exo-Medium.ttf?url';
import openSansLightUrl from './fonts/OpenSans/OpenSans-Light.ttf?url';
import openSansLightItalicUrl from './fonts/OpenSans/OpenSans-LightItalic.ttf?url';
import openSansRegularUrl from './fonts/OpenSans/OpenSans-Regular.ttf?url';
import openSansItalicUrl from './fonts/OpenSans/OpenSans-Italic.ttf?url';
import openSansSemiboldUrl from './fonts/OpenSans/OpenSans-Semibold.ttf?url';

// unit-calculation:
// var marginInPoints = marginInCentimeter / 2.54 * 72
// source: https://github.com/bpampuch/pdfmake/issues/334

export const FIRST_PAGE_MAX_HEIGHT = 412 + 29.238; // 29.238 is headline-height
export const PAGE_MAX_HEIGHT = 572;

export const PAGE_MARGINS = [57, 110, 38, 100];

export const IMAGES = {
  backgroundImage,
  logoImage,
};

export const HEADER = {
  image: 'logoImage',
  width: 240,
  margin: [0, 25, 20, 0],
  alignment: 'right',
};

export const BACKGROUND = {
  image: 'backgroundImage',
  width: 400,
  margin: [0, 454, 0, 0],
};

export const LINE_THICKNESS = 0.35;

export const FOOTER = {
  columns: [
    {
      text: Footer.FIRST_COLUMN,
      width: 170,
      margin: [57, 0, 0, 0],
      style: 'footerColumn',
    },
    {
      text: Footer.SECOND_COLUMN,
      width: '*',
      margin: [24, 0, 0, 0],
      style: 'footerColumn',
    },
    {
      text: Footer.THIRD_COLUMN,
      width: 230,
      margin: [27, 0, 38, 0],
      style: 'footerColumn',
    },
  ],
};

// file name -> URL of the font file (loaded lazily when the first PDF is created)
export const FONT_FILES = {
  'Exo-Medium.ttf': exoMediumUrl,
  'OpenSans-Light.ttf': openSansLightUrl,
  'OpenSans-LightItalic.ttf': openSansLightItalicUrl,
  'OpenSans-Regular.ttf': openSansRegularUrl,
  'OpenSans-Italic.ttf': openSansItalicUrl,
  'OpenSans-Semibold.ttf': openSansSemiboldUrl,
};

const singleFont = (file) => ({
  normal: file,
  bold: file,
  italics: file,
  bolditalics: file,
});

export const FONTS = {
  exoMedium: singleFont('Exo-Medium.ttf'),
  openSansLight: singleFont('OpenSans-Light.ttf'),
  openSansRegular: singleFont('OpenSans-Regular.ttf'),
  openSansItalic: singleFont('OpenSans-Italic.ttf'),
  openSansSemibold: singleFont('OpenSans-Semibold.ttf'),
  openSansLightItalic: singleFont('OpenSans-LightItalic.ttf'),
};

export const DEFAULT_STYLE = {
  font: 'openSansRegular',
  fontSize: 12,
};

export const STYLES = {
  tableHeader: {
    font: 'exoMedium',
    fillColor: '#2E91AD',
    color: '#FFFFFF',
  },
  footerColumn: {
    fontSize: 10,
    lineHeight: 1.3,
  },
  header: {
    font: 'exoMedium',
    fontSize: 22,
    margin: [0, 10, 0, 10],
  },
  right: {
    alignment: 'right',
  },
  unit: {
    margin: [0, 0, -30, 0],
  },
  group: {
    color: '#2E91AD',
    font: 'openSansSemibold',
  },
  positionTitle: {},
  positionText: {
    fontSize: 10,
    font: 'openSansLight',
  },
  alternativeText: {
    font: 'openSansItalic',
  },
  footerText: {},
  headerText: {},
};

export const TABLE_HEADER = {
  table: {
    widths: [30, '*', 52, 75, 75],
    body: [
      [
        {
          text: 'Pos.',
          style: 'tableHeader',
        },
        {
          text: 'Bezeichnung',
          style: 'tableHeader',
        },
        {
          text: 'Menge',
          style: 'tableHeader',
        },
        {
          text: 'Einzelpreis',
          style: ['tableHeader', 'right'],
        },
        {
          text: 'Gesamt',
          style: ['tableHeader', 'right'],
        },
      ],
    ],
  },
  layout: {
    hLineWidth: () => 0,
    vLineWidth: () => -0.15,
    vLineColor: () => '#2E91AD',
  },
};
