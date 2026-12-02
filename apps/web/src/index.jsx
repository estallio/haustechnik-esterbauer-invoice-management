import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { RouterProvider } from 'react-router';

import 'normalize.css';
import './init';
import './global.scss';

import { store } from './store';
import { router } from './router';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <Provider store={store}>
      <RouterProvider router={router} />
    </Provider>
  </StrictMode>,
);

if (import.meta.env.DEV) {
  import('./dev/seed').then(({ seedTestData }) => {
    window.seedTestData = seedTestData;
  });
}
