import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
import './styles/app.css'
import { applyTheme, readTheme } from './lib/theme'
import { initializeLocale } from './lib/i18n'

applyTheme(readTheme())
initializeLocale()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary fullPage>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
