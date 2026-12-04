import "@/lib/browser-compat"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { createBrowserRouter, RouterProvider } from "react-router-dom"

import "./index.css"
import "@/i18n"
import App from "./App.tsx"
import { AnimatedToastProvider } from "@/components/animated-toast-provider"
import { BrandingProvider } from "@/components/branding-provider"
import { AuthProvider } from "@/components/auth-provider"
import { ThemeProvider } from "@/components/theme-provider.tsx"
import { TooltipProvider } from "@/components/ui/tooltip"

function Application() {
  return (
    <AuthProvider>
      <ThemeProvider>
        <BrandingProvider>
          <AnimatedToastProvider>
            <TooltipProvider>
              <App />
            </TooltipProvider>
          </AnimatedToastProvider>
        </BrandingProvider>
      </ThemeProvider>
    </AuthProvider>
  )
}

if (location.pathname === "/client/") {
  history.replaceState(history.state, "", "/client" + location.search + location.hash)
}

const router = createBrowserRouter([{ path: "/client/*", element: <Application /> }])

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>
)
