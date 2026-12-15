'use client'

import * as React from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import {
  House,
  Search,
  Bell,
  Upload,
  Settings,
  LogOut,
  PenLine,
  MessagesSquare,
  AudioLines,
  ArrowUpCircle,
  User,
  ChevronsLeft,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { useAuthStore } from '@/stores/auth-store'
import { useUploadStore, visibleFiles, isOnItsWay, uploadsThatWouldStop } from '@/stores/upload-store'
import { useNotificationStore } from '@/stores/notification-store'
import { useBranding } from '@/components/shared/branding-provider'
import { useResolvedTheme } from '@/hooks/use-resolved-theme'
import { resolveBrandingLogo } from '@/lib/branding-logo'
import { Avatar } from '@/components/shared/avatar'
import { ThemedDefaultLogo } from '@/components/shared/themed-default-logo'
import { MacAppItem } from '@/components/layout/mac-app-item'
import { NotificationDrawer } from './notification-drawer'
import useSWR from 'swr'
import { api } from '@/lib/api'
import { StorageUsage, StorageRing } from '@/components/shared/storage-usage'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { useAfterClose } from '@/components/shared/item-menu'
import { useServerVersion, useUpdateCheck, versionDate, versionName } from '@/lib/fork-version'
import { useWorkspace } from '@/lib/workspace'
import { useChatChannels } from '@/lib/chat'
import type { InstanceSettings } from '@/types'

interface NavItem {
  href: string
  label: string
  icon: React.ElementType
}

const navItems: NavItem[] = [
  // Frame.io's rail: Home (every project), then Search.
  { href: '/projects', label: 'Home', icon: House },
  { href: '/search', label: 'Search', icon: Search },
  // Your own workspace (fork): scripts and titles outside any project.
  // Chat (fork): project channels and direct messages.
  { href: '/chat', label: 'Chat', icon: MessagesSquare },
  { href: '/workspace', label: 'My workspace', icon: PenLine },
  // The sound effects library (fork).
  { href: '/sfx', label: 'Sound effects', icon: AudioLines },
]

interface SidebarProps {
  /** Leave out the phone tab bar (the asset viewer has its own bottom sheet). */
  hideMobileBar?: boolean
  collapsed: boolean
  onToggle: () => void
}

export function Sidebar({ collapsed, onToggle, hideMobileBar = false }: SidebarProps) {
  const pathname = usePathname()
  const { user, logout, isSuperAdmin } = useAuthStore()
  const serverVersion = useServerVersion()
  // Pages of your workspace live under /projects/<its id>: light up
  // "My workspace", not Home, there.
  const { workspace } = useWorkspace(false)
  const chat = useChatChannels()
  const inWorkspace = pathname.startsWith('/workspace') || (!!workspace && pathname.startsWith(`/projects/${workspace.id}`))
  const { data: updateCheck } = useUpdateCheck()
  const updatesWaiting = updateCheck?.behind ?? 0
  const togglePanel = useUploadStore((s) => s.togglePanel)
  const setPanelOpen = useUploadStore((s) => s.setPanelOpen)
  const panelOpen = useUploadStore((s) => s.panelOpen)
  // Only when open: every store write is a write of the persisted upload rows.
  const closeUploadsPanel = () => { if (panelOpen) setPanelOpen(false) }
  // A count, not the rows, so progress writes don't re-render the sidebar.
  // The signed-in account's uploads only, though another's may still be running.
  const activeUploads = useUploadStore((s) => visibleFiles(s).filter(isOnItsWay).length)
  const { unreadCount, fetchNotifications } = useNotificationStore()
  const { orgName, orgLogoDark, orgLogoLight } = useBranding()
  // Resolved, not the raw preference: 'system' is neither 'light' nor 'dark',
  // so comparing it directly handed a system-light viewer the dark-background
  // logo on a light page.
  const theme = useResolvedTheme()
  const customLogo = resolveBrandingLogo({
    theme,
    darkUrl: orgLogoDark,
    lightUrl: orgLogoLight,
  })
  const [notifOpen, setNotifOpen] = React.useState(false)
  // The Log out confirmation, and how many uploads it says will stop. Counted
  // when the item is picked and left alone after, so the sentence does not
  // change under the pointer, or while the dialog fades out.
  const [logoutAsk, setLogoutAsk] = React.useState({ open: false, uploads: 0 })

  // Logging out loads /login, which takes every upload this tab is running or
  // holding with it, so ask first. Nothing is cleared until the answer is yes.
  //
  // The question is asked once the menu has fully closed, not from inside the
  // pick: a dialog that opens while the closing menu still holds <body> at
  // `pointer-events: none` saves that lock as the value to restore, and the
  // page can stay unclickable after Cancel. See `useAfterClose`.
  const { schedule: afterMenuCloses, onCloseAutoFocus } = useAfterClose()
  function requestLogout() {
    const n = uploadsThatWouldStop()
    if (n === 0) logout()
    else afterMenuCloses(() => setLogoutAsk({ open: true, uploads: n }))
  }
  const { data: instance } = useSWR<InstanceSettings>(
    '/instance/settings',
    () => api.get<InstanceSettings>('/instance/settings'),
  )

  React.useEffect(() => {
    fetchNotifications()
  }, [fetchNotifications])

  return (
    <>
      <aside
        className={cn(
          // Phones get the tab bar below instead: a 52px rail is a sixth of
          // a 375px screen.
          'ff-rail fixed left-0 top-0 z-30 hidden md:flex h-screen flex-col border-r border-border',
          'bg-bg-secondary transition-[width] duration-200 overflow-hidden',
          collapsed ? 'w-[52px]' : 'w-[220px]',
        )}
      >
        {/* Logo */}
        <div
          className={cn(
            // 48px, as the top bar beside it, so their bottom lines meet.
            'ff-rail-logo flex h-12 items-center shrink-0 border-b border-border',
            collapsed ? 'justify-center px-0' : 'px-4 gap-2.5',
          )}
        >
          {customLogo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={customLogo}
              alt={orgName}
              className="h-7 w-7 shrink-0 object-contain rounded"
            />
          ) : (
            <ThemedDefaultLogo
              variant="icon"
              alt={orgName}
              className="h-7 w-7 shrink-0 object-contain"
            />
          )}
          {!collapsed && (
            <span className="text-sm font-semibold text-text-primary tracking-tight truncate">
              {orgName}
            </span>
          )}
        </div>

        {/* Navigation */}
        <nav className="flex-1 overflow-y-auto overflow-x-hidden py-2 px-2 space-y-0.5">
          {navItems.map((item) => {
            const isActive =
              item.href === '/workspace'
                ? inWorkspace
                : item.href === '/projects'
                  ? pathname.startsWith(item.href) && !inWorkspace
                  : pathname.startsWith(item.href)
            const Icon = item.icon
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => { setNotifOpen(false); closeUploadsPanel() }}
                className={cn(
                  'group relative flex items-center rounded-md transition-colors duration-100',
                  collapsed ? 'justify-center h-9 w-9 mx-auto' : 'gap-2.5 px-2.5 h-9',
                  isActive
                    ? 'bg-bg-hover text-text-primary'
                    : 'text-text-secondary hover:bg-bg-hover/60 hover:text-text-primary',
                )}
                title={collapsed ? item.label : undefined}
              >
                <Icon
                  className="h-[18px] w-[18px] shrink-0"
                  strokeWidth={isActive ? 2 : 1.5}
                />
                {!collapsed && (
                  <span
                    className={cn('text-[13px]', isActive && 'font-medium')}
                  >
                    {item.label}
                  </span>
                )}
                {item.href === '/chat' && (chat.mentions > 0 || chat.unread > 0) && (
                  <span
                    aria-label={chat.mentions ? `${chat.mentions} mentions` : 'Unread messages'}
                    className={cn(
                      collapsed ? 'absolute right-0.5 top-0.5' : 'ml-auto',
                      chat.mentions > 0
                        ? 'min-w-[16px] rounded-full bg-status-error px-1 text-center text-[10px] font-bold leading-4 text-white'
                        : 'h-2 w-2 rounded-full bg-accent',
                    )}
                  >
                    {chat.mentions > 0 ? chat.mentions : null}
                  </span>
                )}
              </Link>
            )
          })}

          {/* Notifications button. The rail stays live beside the uploads
              panel, and the drawer opens in the panel's place, so it closes the
              panel rather than opening on top of it. */}
          <button
            onClick={() => { closeUploadsPanel(); setNotifOpen((v) => !v) }}
            className={cn(
              'group relative flex w-full items-center rounded-md transition-colors duration-100',
              collapsed ? 'justify-center h-9 w-9 mx-auto' : 'gap-2.5 px-2.5 h-9',
              notifOpen
                ? 'bg-bg-hover text-text-primary'
                : 'text-text-secondary hover:bg-bg-hover/60 hover:text-text-primary',
            )}
            title={collapsed ? 'Notifications' : undefined}
          >
            <div className="relative shrink-0">
              <Bell
                className="h-[18px] w-[18px]"
                strokeWidth={notifOpen ? 2 : 1.5}
              />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-status-error px-0.5 text-[9px] font-bold text-white">
                  {unreadCount}
                </span>
              )}
            </div>
            {!collapsed && (
              <span className={cn('text-[13px]', notifOpen && 'font-medium')}>
                Notifications
              </span>
            )}
          </button>

          {/* Uploads button */}
          <button
            onClick={() => { setNotifOpen(false); togglePanel() }}
            className={cn(
              'group relative flex w-full items-center rounded-md transition-colors duration-100',
              collapsed ? 'justify-center h-9 w-9 mx-auto' : 'gap-2.5 px-2.5 h-9',
              panelOpen
                ? 'bg-bg-hover text-text-primary'
                : 'text-text-secondary hover:bg-bg-hover/60 hover:text-text-primary',
            )}
            title={collapsed ? 'Uploads' : undefined}
          >
            <div className="relative shrink-0">
              <Upload className="h-[18px] w-[18px]" strokeWidth={panelOpen ? 2 : 1.5} />
              {activeUploads > 0 && (
                <span className="absolute -top-1 -right-1.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-accent px-0.5 text-[9px] font-bold text-accent-foreground">
                  {activeUploads}
                </span>
              )}
            </div>
            {!collapsed && (
              <span className={cn('text-[13px]', panelOpen && 'font-medium')}>
                Uploads
              </span>
            )}
          </button>
      </nav>

      {/* Bottom section */}
      <div className="border-t border-border p-2 space-y-1 shrink-0">
        {/* Instance storage indicator — ring when collapsed, used/limit bar when expanded */}
        {instance && (
          <div className={cn(collapsed ? 'flex justify-center py-1' : 'px-2.5 py-1.5')}>
            {collapsed ? (
              <StorageRing
                used={instance.storage_used_bytes}
                limit={instance.storage_limit_bytes}
              />
            ) : (
              <StorageUsage
                used={instance.storage_used_bytes}
                limit={instance.storage_limit_bytes}
                variant="sidebar"
              />
            )}
          </div>
        )}

        <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button
                className={cn(
                  'flex w-full items-center rounded-md text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors',
                  collapsed ? 'justify-center h-9 w-9 mx-auto' : 'gap-2.5 px-2 py-1.5',
                )}
                title={collapsed ? (user?.name ?? 'Account') : undefined}
              >
                <Avatar src={user?.avatar_url} name={user?.name} color={user?.avatar_color} size="sm" />
                {!collapsed && (
                  <div className="flex flex-col items-start overflow-hidden min-w-0">
                    <span className="truncate text-[13px] font-medium text-text-primary leading-tight w-full text-left">
                      {user?.name ?? 'User'}
                    </span>
                    <span className="truncate text-[10px] text-text-tertiary leading-tight w-full text-left">
                      {user?.email ?? ''}
                    </span>
                  </div>
                )}
              </button>
            </DropdownMenu.Trigger>

            <DropdownMenu.Portal>
              <DropdownMenu.Content
                side="top"
                align={collapsed ? 'start' : 'end'}
                sideOffset={8}
                className="z-50 min-w-[180px] rounded-lg border border-border bg-bg-elevated p-1 shadow-xl animate-slide-up"
                onCloseAutoFocus={onCloseAutoFocus}
              >
                <DropdownMenu.Item asChild>
                  <Link
                    href="/settings/profile"
                    onClick={closeUploadsPanel}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-[13px] text-text-secondary hover:bg-bg-hover hover:text-text-primary focus:outline-none"
                  >
                    <User className="h-4 w-4" />
                    Profile
                  </Link>
                </DropdownMenu.Item>
                <DropdownMenu.Item asChild>
                  <Link
                    href={isSuperAdmin ? '/settings/instance/users' : '/settings/appearance'}
                    onClick={closeUploadsPanel}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-[13px] text-text-secondary hover:bg-bg-hover hover:text-text-primary focus:outline-none"
                  >
                    <Settings className="h-4 w-4" />
                    Settings
                  </Link>
                </DropdownMenu.Item>
                <MacAppItem className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-[13px] text-text-secondary hover:bg-bg-hover hover:text-text-primary focus:outline-none" />
                {isSuperAdmin && updatesWaiting > 0 && (
                  <DropdownMenu.Item asChild>
                    <Link
                      href="/settings/instance/users#updates"
                      onClick={closeUploadsPanel}
                      className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-[13px] text-accent hover:bg-bg-hover focus:outline-none"
                    >
                      <ArrowUpCircle className="h-4 w-4" />
                      Update available ({updatesWaiting})
                    </Link>
                  </DropdownMenu.Item>
                )}
                <DropdownMenu.Separator className="my-1 h-px bg-border" />
                <DropdownMenu.Item
                  onSelect={requestLogout}
                  className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-[13px] text-status-error hover:bg-status-error/10 focus:outline-none"
                >
                  <LogOut className="h-4 w-4" />
                  Log out
                </DropdownMenu.Item>
                {/* Which version this server runs (fork). */}
                <div
                  className="px-2.5 pb-1 pt-1.5 text-[10px] text-text-tertiary"
                  title={serverVersion ? `${serverVersion.title} · ${serverVersion.short}` : undefined}
                >
                  FreeFrame {versionName(serverVersion)}
                  {serverVersion?.date ? ` · ${versionDate(serverVersion)}` : ''}
                </div>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>

          {/* Collapse toggle */}
          <button
            onClick={onToggle}
            className={cn(
              'flex w-full items-center rounded-md text-text-tertiary hover:bg-bg-hover hover:text-text-secondary transition-colors',
              collapsed ? 'justify-center h-8 w-8 mx-auto' : 'gap-2 px-2.5 h-8',
            )}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            <ChevronsLeft
              className={cn(
                'h-4 w-4 transition-transform',
                collapsed && 'rotate-180',
              )}
            />
            {!collapsed && <span className="text-xs">Collapse</span>}
          </button>
        </div>
      </aside>

      {/* Phone tab bar: the rail's destinations, thumb-height, above the
          home indicator. */}
      {!hideMobileBar && (
        <nav
          aria-label="Main"
          className="md:hidden fixed inset-x-0 bottom-0 z-50 flex border-t border-border bg-bg-secondary/95 backdrop-blur pb-[env(safe-area-inset-bottom)]"
        >
          <Link
            href="/projects"
            onClick={() => { setNotifOpen(false); closeUploadsPanel() }}
            className={cn(
              'flex flex-1 flex-col items-center justify-center gap-0.5 h-14 text-[11px]',
              pathname.startsWith('/projects') && !inWorkspace && !notifOpen && !panelOpen ? 'text-text-primary font-medium' : 'text-text-tertiary',
            )}
          >
            <House className="h-5 w-5" />
            Home
          </Link>
          <Link
            href="/search"
            onClick={() => { setNotifOpen(false); closeUploadsPanel() }}
            className={cn(
              'flex flex-1 flex-col items-center justify-center gap-0.5 h-14 text-[11px]',
              pathname.startsWith('/search') && !notifOpen && !panelOpen ? 'text-text-primary font-medium' : 'text-text-tertiary',
            )}
          >
            <Search className="h-5 w-5" />
            Search
          </Link>
          <Link
            href="/chat"
            onClick={() => { setNotifOpen(false); closeUploadsPanel() }}
            className={cn(
              'relative flex flex-1 flex-col items-center justify-center gap-0.5 h-14 text-[11px]',
              pathname.startsWith('/chat') && !notifOpen && !panelOpen ? 'text-text-primary font-medium' : 'text-text-tertiary',
            )}
          >
            <MessagesSquare className="h-5 w-5" />
            Chat
            {(chat.mentions > 0 || chat.unread > 0) && (
              <span
                className={cn(
                  'absolute top-1.5 left-1/2 ml-1.5',
                  chat.mentions > 0
                    ? 'min-w-[16px] rounded-full bg-status-error px-1 text-center text-[10px] font-bold leading-4 text-white'
                    : 'h-2 w-2 rounded-full bg-accent',
                )}
              >
                {chat.mentions > 0 ? chat.mentions : null}
              </span>
            )}
          </Link>
          <Link
            href="/workspace"
            onClick={() => { setNotifOpen(false); closeUploadsPanel() }}
            className={cn(
              'flex flex-1 flex-col items-center justify-center gap-0.5 h-14 text-[11px]',
              inWorkspace && !notifOpen && !panelOpen ? 'text-text-primary font-medium' : 'text-text-tertiary',
            )}
          >
            <PenLine className="h-5 w-5" />
            Workspace
          </Link>
          <button
            type="button"
            onClick={() => { closeUploadsPanel(); setNotifOpen((v) => !v) }}
            className={cn(
              'flex flex-1 flex-col items-center justify-center gap-0.5 h-14 text-[11px]',
              notifOpen ? 'text-text-primary font-medium' : 'text-text-tertiary',
            )}
          >
            <span className="relative">
              <Bell className="h-5 w-5" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-status-error px-1 text-[10px] font-bold text-white">
                  {unreadCount}
                </span>
              )}
            </span>
            Activity
          </button>
          <button
            type="button"
            onClick={() => { setNotifOpen(false); togglePanel() }}
            className={cn(
              'flex flex-1 flex-col items-center justify-center gap-0.5 h-14 text-[11px]',
              panelOpen ? 'text-text-primary font-medium' : 'text-text-tertiary',
            )}
          >
            <span className="relative">
              <Upload className="h-5 w-5" />
              {activeUploads > 0 && (
                <span className="absolute -top-1 -right-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-bold text-accent-foreground">
                  {activeUploads}
                </span>
              )}
            </span>
            Uploads
          </button>
          <Link
            href="/settings/profile"
            onClick={() => { setNotifOpen(false); closeUploadsPanel() }}
            className="flex flex-1 flex-col items-center justify-center gap-0.5 h-14 text-[11px] text-text-tertiary"
          >
            <Avatar src={user?.avatar_url} name={user?.name} color={user?.avatar_color} size="sm" />
            Account
          </Link>
        </nav>
      )}

      {/* Notification Drawer */}
      <NotificationDrawer
        open={notifOpen}
        onClose={() => setNotifOpen(false)}
        railCollapsed={collapsed}
      />

      <ConfirmDialog
        open={logoutAsk.open}
        onOpenChange={(open) => setLogoutAsk((ask) => ({ ...ask, open }))}
        title={`${logoutAsk.uploads} ${logoutAsk.uploads === 1 ? 'upload' : 'uploads'} will stop. Log out anyway?`}
        confirmLabel="Log out"
        variant="danger"
        onConfirm={logout}
      />
    </>
  )
}
