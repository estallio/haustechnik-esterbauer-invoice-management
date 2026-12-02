import dayjs from 'dayjs';
import customParseFormat from 'dayjs/plugin/customParseFormat';
import 'dayjs/locale/de';

dayjs.extend(customParseFormat);
dayjs.locale('de');

const DATE_FORMAT = 'DD.MM.YYYY';
const PARSE_FORMATS = 'D.M.YYYY';

export const DayPickerStrings = {
  months: [
    'Jänner',
    'Februar',
    'März',
    'April',
    'Mai',
    'Juni',
    'Juli',
    'August',
    'September',
    'Oktober',
    'November',
    'Dezember',
  ],

  shortMonths: [
    'Jan',
    'Feb',
    'März',
    'Apr',
    'Mai',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Okt',
    'Nov',
    'Dez',
  ],

  days: [
    'Sonntag',
    'Montag',
    'Dienstag',
    'Mittwoch',
    'Donnerstag',
    'Freitag',
    'Samstag',
  ],

  shortDays: ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'],

  goToToday: 'Heute',
  prevMonthAriaLabel: 'Vorheriges Monat',
  nextMonthAriaLabel: 'Nächstes Monat',
  prevYearAriaLabel: 'Vorheriges Jahr',
  nextYearAriaLabel: 'Nächstes Jahr',
  closeButtonAriaLabel: 'Schließen',
};

export const formatDate = (date) => {
  return dayjs(date).format(DATE_FORMAT);
};

export const formatDateUnix = (unix) => {
  return dayjs.unix(unix).format(DATE_FORMAT);
};

export const parseDateFromString = (value) => {
  return dayjs(value, PARSE_FORMATS).toDate();
};

export const parseUnixFromString = (value) => {
  return dayjs(value, PARSE_FORMATS).unix();
};
