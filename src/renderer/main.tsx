import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { SavedLanguageGate } from './i18n/SavedLanguageGate';
import { ThemeProvider } from './theme/theme-provider';
import './fonts';
import './styles/global.css';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element #root not found');
}

createRoot(rootElement).render(
  <StrictMode>
    <ThemeProvider>
      <ErrorBoundary>
        <SavedLanguageGate>
          <App />
        </SavedLanguageGate>
      </ErrorBoundary>
    </ThemeProvider>
  </StrictMode>
);
