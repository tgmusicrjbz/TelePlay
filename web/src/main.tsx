import React from 'react'
import ReactDOM from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import { prepareMobileSheet } from './components/useSheetDrag'
import './index.css'
import './player-layout.css'
import './notionyar/notionyar.css'
import AppErrorBoundary from './components/AppErrorBoundary'
import { isEffectivelyOnline } from './lib/connectivity'


// If boot.js itself was dropped, React can still repair it. The versioned
// URL stays intact so the service worker can fall back to its offline copy.
const bootScript=document.querySelector<HTMLScriptElement>('script[src^="/boot.js"]');
if (bootScript && !('komodBootStarted' in window)) {
    window.setTimeout(()=>{
        if ('komodBootStarted' in window) return;
        const retry=document.createElement('script');
        const url=new URL(bootScript.src);
        url.searchParams.set('retry','1');
        retry.src=url.href;
        document.head.appendChild(retry);
    },1500);
}

document.addEventListener('touchstart', prepareMobileSheet, {capture:true, passive:true})
if (import.meta.hot) import.meta.hot.dispose(()=>document.removeEventListener('touchstart', prepareMobileSheet, true))

const queryClient = new QueryClient({
    defaultOptions: {
        queries: {
            staleTime: 1000 * 60 * 5, // 5 minutes
            gcTime: 1000 * 60 * 30,
            retry: (failureCount, error: any) => {
                const status = Number(error?.response?.status || 0)
                return isEffectivelyOnline() && failureCount < 1 && (!status || status === 429 || status >= 500)
            },
            // Telegram WebView fires focus repeatedly while sheets and native
            // pickers open. Mutations already invalidate affected queries, so
            // refetching every visible query on each focus only creates bursts.
            // A phone can switch VPNs while the network adapter stays online.
            // Only retry failed library reads when the user returns to the app.
            refetchOnWindowFocus: query => {
                const status=Number((query.state.error as any)?.response?.status || 0)
                return query.state.status==='error' && isEffectivelyOnline()
                    && (!status || status>=500) && ['files','folders','folderTree','packs'].includes(String(query.queryKey[0]))
                    ? 'always' : false
            },
            refetchOnReconnect: true,
        },
    },
})

ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
        <QueryClientProvider client={queryClient}>
            <AppErrorBoundary>
                <BrowserRouter>
                    <App />
                </BrowserRouter>
            </AppErrorBoundary>
        </QueryClientProvider>
    </React.StrictMode>,
)
