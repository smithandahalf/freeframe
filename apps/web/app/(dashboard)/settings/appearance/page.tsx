'use client'

import * as React from 'react'
import { Monitor, Moon, Sun, Check } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useThemeStore, type Palette, type Theme } from '@/stores/theme-store'
import { useBranding } from '@/components/shared/branding-provider'
import { isWebKitOnly } from '@/lib/hls-bandwidth'
import { playbackEngine, setPlaybackEngine, subscribePlaybackEngine } from '@/lib/playback-engine'

// The dark theme's colours. Swatches: surround, panel, raised, accent.
const palettes: { value: Palette; label: string; description: string; swatch: string[] }[] = [
  {
    value: 'graphite',
    label: 'Graphite',
    description: 'Neutral greys (the original)',
    swatch: ['#0d0d10', '#16161a', '#24242c', '#5b8def'],
  },
  {
    value: 'midnight',
    label: 'Midnight',
    description: 'Deep blue-black, like Frame.io',
    swatch: ['#000000', '#13151d', '#252838', '#5d5bff'],
  },
  {
    value: 'charcoal',
    label: 'Charcoal',
    description: 'Soft warm greys with a clay accent',
    swatch: ['#1a1a19', '#262625', '#30302e', '#d97757'],
  },
]

const themes: { value: Theme; label: string; description: string; icon: React.ElementType }[] = [
  {
    value: 'dark',
    label: 'Dark',
    description: 'Dark background with light text',
    icon: Moon,
  },
  {
    value: 'light',
    label: 'Light',
    description: 'Light background with dark text',
    icon: Sun,
  },
  {
    value: 'system',
    label: 'System',
    description: 'Follows your operating system preference',
    icon: Monitor,
  },
]

const PLAYBACK_CHOICES = [
  {
    engine: 'previous',
    label: 'Previous playback engine',
    note: 'Temporary, in this browser: play video as before the frame-accuracy change. Reopen a video for it to apply.',
  },
  {
    engine: 'safari',
    label: "Safari's own player",
    note: 'Temporary, in this browser: play every video in Safari’s own player, not only quick looks. Reopen a video for it to apply.',
  },
] as const

export default function AppearancePage() {
  const { theme, setTheme, palette, setPalette, roundedPanels, setRoundedPanels } = useThemeStore()
  const { orgName } = useBranding()
  const playback = React.useSyncExternalStore(subscribePlaybackEngine, playbackEngine, () => 'current' as const)
  const webkit = React.useSyncExternalStore(() => () => {}, isWebKitOnly, () => false)

  return (
    <div className="p-6 max-w-2xl">
      <div className="mb-6">
        <h2 className="text-lg font-semibold text-text-primary">Appearance</h2>
        <p className="text-sm text-text-tertiary mt-1">
          Customize how {orgName} looks on your device.
        </p>
      </div>

      {/* Theme selector */}
      <div className="space-y-3">
        <h3 className="text-sm font-medium text-text-primary">Theme</h3>
        <div className="grid grid-cols-3 gap-3">
          {themes.map((t) => {
            const Icon = t.icon
            const isActive = theme === t.value
            return (
              <button
                key={t.value}
                onClick={() => setTheme(t.value)}
                className={cn(
                  'relative flex flex-col items-center gap-3 rounded-xl border p-4 transition-all text-center',
                  isActive
                    ? 'border-accent bg-accent/5 ring-1 ring-accent/30'
                    : 'border-border bg-bg-secondary hover:bg-bg-tertiary hover:border-border-focus',
                )}
              >
                {/* Preview */}
                <div
                  className={cn(
                    'w-full aspect-[4/3] rounded-lg border overflow-hidden flex flex-col',
                    t.value === 'dark' && 'bg-[#0d0d10] border-[#2e2e3a]',
                    t.value === 'light' && 'bg-white border-[#e0e0e6]',
                    t.value === 'system' && 'border-[#2e2e3a]',
                  )}
                >
                  {t.value === 'system' ? (
                    <div className="flex-1 flex">
                      <div className="flex-1 bg-[#0d0d10]" />
                      <div className="flex-1 bg-white" />
                    </div>
                  ) : (
                    <>
                      <div
                        className={cn(
                          'h-2.5 flex items-center gap-1 px-2',
                          t.value === 'dark' ? 'bg-[#16161a]' : 'bg-[#f0f0f4]',
                        )}
                      >
                        <div className={cn('h-1 w-1 rounded-full', t.value === 'dark' ? 'bg-[#5e5e6e]' : 'bg-[#c0c0c8]')} />
                        <div className={cn('h-1 w-1 rounded-full', t.value === 'dark' ? 'bg-[#5e5e6e]' : 'bg-[#c0c0c8]')} />
                        <div className={cn('h-1 w-1 rounded-full', t.value === 'dark' ? 'bg-[#5e5e6e]' : 'bg-[#c0c0c8]')} />
                      </div>
                      <div className="flex-1 flex gap-px p-1">
                        <div className={cn('w-1/4 rounded-sm', t.value === 'dark' ? 'bg-[#16161a]' : 'bg-[#f0f0f4]')} />
                        <div className="flex-1 flex flex-col gap-px p-0.5">
                          <div className={cn('h-1/2 rounded-sm', t.value === 'dark' ? 'bg-[#1e1e24]' : 'bg-[#e8e8ee]')} />
                          <div className={cn('h-1/2 rounded-sm', t.value === 'dark' ? 'bg-[#1e1e24]' : 'bg-[#e8e8ee]')} />
                        </div>
                      </div>
                    </>
                  )}
                </div>

                {/* Label */}
                <div>
                  <div className="flex items-center justify-center gap-1.5">
                    <Icon className="h-4 w-4 text-text-secondary" />
                    <span className="text-sm font-medium text-text-primary">{t.label}</span>
                  </div>
                  <p className="text-2xs text-text-tertiary mt-0.5">{t.description}</p>
                </div>

                {/* Active indicator */}
                {isActive && (
                  <div className="absolute top-2 right-2 flex h-5 w-5 items-center justify-center rounded-full bg-accent text-accent-foreground">
                    <Check className="h-3 w-3" />
                  </div>
                )}
              </button>
            )
          })}
        </div>
      </div>

      {/* Palette: the dark theme's colours */}
      <div className="mt-8 space-y-3">
        <div>
          <h3 className="text-sm font-medium text-text-primary">Dark palette</h3>
          <p className="mt-0.5 text-xs text-text-tertiary">The colours used by the dark theme, in this browser.</p>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {palettes.map((p) => {
            const isActive = palette === p.value
            return (
              <button
                key={p.value}
                type="button"
                onClick={() => setPalette(p.value)}
                aria-pressed={isActive}
                className={cn(
                  'relative flex items-center gap-3 rounded-xl border p-3 text-left transition-all',
                  isActive
                    ? 'border-accent bg-accent/5 ring-1 ring-accent/30'
                    : 'border-border bg-bg-secondary hover:bg-bg-tertiary hover:border-border-focus',
                )}
              >
                <span className="flex h-10 w-16 shrink-0 overflow-hidden rounded-md border border-white/10">
                  {p.swatch.map((c) => (
                    <span key={c} className="flex-1" style={{ background: c }} />
                  ))}
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-text-primary">{p.label}</span>
                  <span className="block text-2xs text-text-tertiary">{p.description}</span>
                </span>
                {isActive && (
                  <span className="absolute top-2 right-2 flex h-5 w-5 items-center justify-center rounded-full bg-accent text-accent-foreground">
                    <Check className="h-3 w-3" />
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </div>

      {/* Rounded panels */}
      <label className="mt-8 flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-border bg-bg-secondary p-4">
        <span>
          <span className="block text-sm font-medium text-text-primary">Rounded panels</span>
          <span className="mt-0.5 block text-xs text-text-tertiary">
            Set the main area into a dark surround with softly rounded corners, as Frame.io does.
          </span>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={roundedPanels}
          onChange={(e) => setRoundedPanels(e.target.checked)}
          className="peer sr-only"
        />
        <span
          aria-hidden
          className={cn(
            'relative h-5 w-9 shrink-0 rounded-full transition-colors',
            roundedPanels ? 'bg-accent' : 'bg-bg-hover',
          )}
        >
          <span
            className={cn(
              'absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform',
              roundedPanels ? 'translate-x-[18px]' : 'translate-x-0.5',
            )}
          />
        </span>
      </label>

      {/* Playback (fork, #386): ways back, kept until the new default has been lived with. */}
      {PLAYBACK_CHOICES.filter((c) => webkit || c.engine !== 'safari').map((c) => {
        const on = playback === c.engine
        return (
          <label
            key={c.engine}
            className="mt-8 flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-border bg-bg-secondary p-4"
          >
            <span>
              <span className="block text-sm font-medium text-text-primary">{c.label}</span>
              <span className="mt-0.5 block text-xs text-text-tertiary">{c.note}</span>
            </span>
            <input
              type="checkbox"
              role="switch"
              checked={on}
              onChange={(e) => setPlaybackEngine(e.target.checked ? c.engine : 'current')}
              className="peer sr-only"
            />
            <span
              aria-hidden
              className={cn('relative h-5 w-9 shrink-0 rounded-full transition-colors', on ? 'bg-accent' : 'bg-bg-hover')}
            >
              <span
                className={cn(
                  'absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform',
                  on ? 'translate-x-[18px]' : 'translate-x-0.5',
                )}
              />
            </span>
          </label>
        )
      })}
    </div>
  )
}
