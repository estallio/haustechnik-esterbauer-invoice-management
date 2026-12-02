import { loadTheme, registerIcons } from '@fluentui/react';

import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
  faPlus,
  faPenToSquare,
  faFileInvoice,
  faFileInvoiceDollar,
  faCopy,
  faPrint,
  faTrashCan,
  faChevronDown,
  faChevronRight,
  faCalendarDays,
  faArrowUp,
  faArrowDown,
  faArrowLeft,
  faFloppyDisk,
  faEllipsis,
  faCircleCheck,
  faCircleXmark,
  faFileSignature,
  faFileContract,
  faUpDown,
  faXmark,
  faDownload,
  faUpload,
} from '@fortawesome/free-solid-svg-icons';

// Fluent UI's own icon font is not used (license), Font Awesome icons are
// registered under the Fluent icon names used throughout the app instead.
registerIcons({
  icons: {
    Add: <FontAwesomeIcon icon={faPlus} />,
    Edit: <FontAwesomeIcon icon={faPenToSquare} />,
    Offer: <FontAwesomeIcon icon={faFileInvoice} />,
    Invoice: <FontAwesomeIcon icon={faFileInvoiceDollar} />,
    Copy: <FontAwesomeIcon icon={faCopy} />,
    Print: <FontAwesomeIcon icon={faPrint} />,
    Delete: <FontAwesomeIcon icon={faTrashCan} />,
    ChevronDown: <FontAwesomeIcon icon={faChevronDown} />,
    ChevronRight: <FontAwesomeIcon icon={faChevronRight} />,
    Calendar: <FontAwesomeIcon icon={faCalendarDays} />,
    Up: <FontAwesomeIcon icon={faArrowUp} />,
    Down: <FontAwesomeIcon icon={faArrowDown} />,
    Back: <FontAwesomeIcon icon={faArrowLeft} />,
    Save: <FontAwesomeIcon icon={faFloppyDisk} />,
    More: <FontAwesomeIcon icon={faEllipsis} />,
    Completed: <FontAwesomeIcon icon={faCircleCheck} />,
    ErrorBadge: <FontAwesomeIcon icon={faCircleXmark} />,
    FieldChanged: <FontAwesomeIcon icon={faFileSignature} />,
    FieldNotChanged: <FontAwesomeIcon icon={faFileContract} />,
    DragObject: <FontAwesomeIcon icon={faUpDown} />,
    Cancel: <FontAwesomeIcon icon={faXmark} />,
    Download: <FontAwesomeIcon icon={faDownload} />,
    Upload: <FontAwesomeIcon icon={faUpload} />,
  },
});

loadTheme({
  defaultFontStyle: {
    fontFamily: "'Open Sans', sans-serif",
  },
});
