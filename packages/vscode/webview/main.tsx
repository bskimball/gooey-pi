import { ApexButton, EmptyState, ErrorBoundary, IconContext } from 'apex-ui'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@/styles.css'
import '@/styles/ink-bloom.css'
import './apex.css'
import { App } from './App'
import { applyInkBloom, installApexShim, syncTheme } from './host'

installApexShim()
syncTheme()
applyInkBloom()

const ICON_CONTEXT = { weight: 'regular' as const }

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <IconContext.Provider value={ICON_CONTEXT}>
      <ErrorBoundary
        fallback={
          <EmptyState
            className="app-error-fallback"
            role="alert"
            title="Apex hit an unexpected error"
            action={
              <ApexButton variant="primary" onClick={() => window.location.reload()}>
                Reload Apex
              </ApexButton>
            }
          >
            Reload to continue.
          </EmptyState>
        }
      >
        <App />
      </ErrorBoundary>
    </IconContext.Provider>
  </StrictMode>,
)
