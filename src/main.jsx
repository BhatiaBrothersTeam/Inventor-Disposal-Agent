import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import './index.css'
import App from './App.jsx'
import { AuthProvider } from './context/AuthContext'
import { DivisionProvider } from './context/DivisionContext'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <AuthProvider>
      <DivisionProvider>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </DivisionProvider>
    </AuthProvider>
  </StrictMode>,
)
