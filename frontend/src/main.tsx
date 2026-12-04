import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './styles/app.css'
import { applyTheme, readTheme } from './lib/theme'
import { initializeLocale } from './lib/i18n'

applyTheme(readTheme())
initializeLocale()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
