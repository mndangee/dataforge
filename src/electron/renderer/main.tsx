import '../../styles/globals.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { usesHashRouting } from '../../libs/app-navigation'

// 개발 서버에서는 이전 해시 링크를 첫 렌더링 전에 경로로 바꿔 홈을 거쳐 가지 않는다.
if (!usesHashRouting() && window.location.hash) {
  const route = window.location.hash.slice(1).trim().replace(/^\/+/, '')
  window.history.replaceState(null, '', route === 'home' ? '/' : `/${route}`)
}

const rootEl = document.getElementById('root')
if (!rootEl) throw new Error('Missing #root element')

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>
)
