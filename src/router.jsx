import { createBrowserRouter, Navigate } from 'react-router';

import ROUTES from './containers/Router/routes';

import DocumentsPage from './containers/Pages/Documents';
import DocumentPage from './containers/Pages/Document';
import NoPageFoundPage from './containers/Pages/NoPageFound';

export const router = createBrowserRouter(
  [
    { path: '/', element: <Navigate to={ROUTES.DOCUMENTS} replace /> },
    { path: '/index.html', element: <Navigate to="/" replace /> },
    { path: ROUTES.DOCUMENTS, element: <DocumentsPage /> },
    { path: ROUTES.DOCUMENT, element: <DocumentPage /> },
    { path: '*', element: <NoPageFoundPage /> },
  ],
  { basename: import.meta.env.BASE_URL },
);
