import type React from "react"
import type { Metadata, Viewport } from "next"
import { Inter } from "next/font/google"
import "./globals.css"
import { ThemeProvider } from "@/components/theme-provider"
import { AuthProvider } from "@/lib/auth-context"
import { TransactionsProvider } from "@/lib/transactions-context"
import { BudgetProvider } from "@/lib/budget-context"
import { UIProvider } from "@/lib/ui-context"
import { NotificationsProvider } from "@/lib/notifications-context"
import { GoalsProvider } from "@/lib/goals-context"
import { ErrorBoundary } from "@/components/error-boundary"
import { Toaster } from "@/components/ui/sonner"
import { BackendWakeup } from "@/components/backend-wakeup"
import { cn } from "@/lib/utils"

const inter = Inter({ subsets: ["latin"], preload: false })

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || "https://finsync-w6ce.onrender.com"
const TITLE = "FinSync - Unified Finance Platform"
const DESCRIPTION = "Track finances, analyze stocks, and simulate trading all in one place"

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: TITLE,
  description: DESCRIPTION,
  applicationName: "FinSync",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "16x16 32x32 48x48" },
      { url: "/favicon.svg", type: "image/svg+xml" },
    ],
    apple: { url: "/apple-touch-icon.png", sizes: "180x180" },
  },
  openGraph: {
    type: "website",
    siteName: "FinSync",
    title: TITLE,
    description: DESCRIPTION,
    url: "/",
    images: [{ url: "/og-image.png", width: 1200, height: 630, alt: "FinSync" }],
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: DESCRIPTION,
    images: ["/og-image.png"],
  },
}

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#FFFFFF" },
    { media: "(prefers-color-scheme: dark)", color: "#0A0A0A" },
  ],
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={cn("min-h-screen bg-background antialiased", inter.className)}>
        <ErrorBoundary>
          <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
            <UIProvider>
              <AuthProvider>
                <TransactionsProvider>
                  <BudgetProvider>
                    <NotificationsProvider>
                      <GoalsProvider>
                        <BackendWakeup />
                        <div className="flex min-h-screen flex-col bg-background">
                          {children}
                        </div>
                      </GoalsProvider>
                    </NotificationsProvider>
                  </BudgetProvider>
                </TransactionsProvider>
              </AuthProvider>
            </UIProvider>
          </ThemeProvider>
        </ErrorBoundary>
        <Toaster />
      </body>
    </html>
  )
}