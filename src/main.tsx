import * as React from 'react'
import * as ReactDOM from 'react-dom/client'
import App from './App'
import FeedbackHost from './components/FeedbackHost'
import AppUpdateBanner from './components/AppUpdateBanner'
import './index.css'
import { QueryClientProvider } from '@tanstack/react-query'
import { queryClient } from './services/queryClient'

ReactDOM.createRoot(document.getElementById('root')!).render(
    <QueryClientProvider client={queryClient}>
        <App />
        <FeedbackHost />
        <AppUpdateBanner />
    </QueryClientProvider>,
)
