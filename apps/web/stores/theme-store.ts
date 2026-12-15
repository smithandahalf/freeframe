import { getAccessToken } from '@/lib/auth'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export type Theme = 'dark' | 'light' | 'system'
/** The dark theme's colours: the original greys, Frame.io-like midnight
 *  blue, or warm charcoal with a clay accent. */
export type Palette = 'graphite' | 'midnight' | 'charcoal'

interface ThemeState {
  theme: Theme
  palette: Palette
  /** The main area as a rounded card on a dark surround, as Frame.io lays out. */
  roundedPanels: boolean
  setPalette: (palette: Palette) => void
  setRoundedPanels: (on: boolean) => void
  /** Apply theme locally only (no server save) — used by initializer */
  applyTheme: (theme: Theme) => void
  /** Set theme + save to server — used by settings page */
  setTheme: (theme: Theme) => void
  /** Sync from server preferences (on login) — only if server has a value */
  syncFromServer: (preferences: Record<string, unknown>) => void
}

/** Resolve 'system' against the OS setting — matches the bootstrap script in app/layout.tsx. */
export function resolveTheme(theme: Theme): 'dark' | 'light' {
  if (theme === 'system') {
    if (typeof window !== 'undefined') {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
    }
    return 'dark'
  }
  return theme
}

function applyToDOM(theme: Theme) {
  if (typeof document === 'undefined') return
  document.documentElement.setAttribute('data-theme', resolveTheme(theme))
}

function applyLookToDOM(palette: Palette, roundedPanels: boolean) {
  if (typeof document === 'undefined') return
  document.documentElement.setAttribute('data-palette', palette)
  document.documentElement.setAttribute('data-panels', roundedPanels ? 'rounded' : 'flat')
}

async function saveToServer(theme: Theme) {
  try {
    const token = typeof window !== 'undefined' ? getAccessToken() : null
    if (!token) return
    const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'
    await fetch(`${API_URL}/auth/me/preferences`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ theme }),
    })
  } catch {}
}

export const useThemeStore = create<ThemeState>()(
  persist(
    (set) => ({
      theme: 'dark',
      palette: 'graphite',
      roundedPanels: false,

      // Kept in this browser only, like the view settings.
      setPalette: (palette) => {
        applyLookToDOM(palette, useThemeStore.getState().roundedPanels)
        set({ palette })
      },
      setRoundedPanels: (on) => {
        applyLookToDOM(useThemeStore.getState().palette, on)
        set({ roundedPanels: on })
      },

      applyTheme: (theme) => {
        applyToDOM(theme)
        set({ theme })
      },

      setTheme: (theme) => {
        applyToDOM(theme)
        set({ theme })
        saveToServer(theme)
      },

      syncFromServer: (preferences) => {
        const serverTheme = preferences?.theme as Theme | undefined
        if (serverTheme && ['dark', 'light', 'system'].includes(serverTheme)) {
          applyToDOM(serverTheme)
          set({ theme: serverTheme })
        }
      },
    }),
    {
      name: 'ff-theme',
      onRehydrateStorage: () => (state) => {
        // Apply theme as soon as localStorage is loaded (before React renders)
        if (state) {
          applyToDOM(state.theme)
          applyLookToDOM(state.palette ?? 'graphite', !!state.roundedPanels)
        }
      },
    },
  ),
)
