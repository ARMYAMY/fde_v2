import { StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { HashRouter } from 'react-router'
import { TRPCProvider } from '@/providers/trpc-provider'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { NotificationProvider } from '@/components/common/AppNotifications'
import { ConfirmProvider } from '@/components/common/AppConfirm'
import './index.css'
import App from './App.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <NotificationProvider>
        <ConfirmProvider>
          <HashRouter>
            <TRPCProvider>
              <Suspense fallback={<div role="status" className="p-6 text-sm text-slate-500">正在打开页面…</div>}>
                <App />
              </Suspense>
            </TRPCProvider>
          </HashRouter>
        </ConfirmProvider>
      </NotificationProvider>
    </ErrorBoundary>
  </StrictMode>,
)
