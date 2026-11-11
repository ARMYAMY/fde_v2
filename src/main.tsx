import { initializeSession } from '@/lib/browserSession'
import { StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { HashRouter } from 'react-router'
import { TRPCProvider } from '@/providers/trpc'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import './index.css'
import App from './App.tsx'

const root = createRoot(document.getElementById('root')!)
initializeSession().then(ready => ready && root.render(
  <StrictMode>
    <ErrorBoundary>
      <HashRouter>
        <TRPCProvider>
          <Suspense fallback={<div role="status" className="p-6 text-sm text-slate-500">正在打开页面…</div>}>
            <App />
          </Suspense>
        </TRPCProvider>
      </HashRouter>
    </ErrorBoundary>
  </StrictMode>,
)).catch(() => root.render(<p role="alert" className="p-6">无法读取登录状态，请允许此站点使用浏览器存储后刷新。</p>))
