import { useState } from 'react'
import logo from './assets/minilikha-logo.png'
import { NavIcon, Toast } from './utils.jsx'
import { SIDEBAR_ITEMS } from './constants.js'
import SearchBox from './topbar/SearchBox.jsx'
import NotificationBell from './topbar/NotificationBell.jsx'
import UserMenu from './topbar/UserMenu.jsx'
import LogoutDialog from './topbar/LogoutDialog.jsx'

const SHORT_LABELS = { dashboard: 'Home', organizations: 'Orgs', products: 'Products', inventory: 'Stock', transactions: 'Sales', customers: 'Clients', reports: 'Reports', staff: 'Staff', settings: 'Settings' }

// Settings stays in the desktop sidebar; on mobile it lives in the profile menu
const MOBILE_ITEMS = SIDEBAR_ITEMS.filter(item => item.key !== 'settings')

export default function Layout({ page, setPage, children, toast, setToast, notifications, setNotifications, onMarkNotificationRead, onMarkAllRead, onDeleteNotification, openNotification, data, openOrg, onSelectSearchResult, onRefresh, refreshing = false, avatar, account }) {
  const [search, setSearch] = useState('')
  const [showBell, setShowBell] = useState(false)
  const [showUser, setShowUser] = useState(false)
  const [confirmLogout, setConfirmLogout] = useState(false)
  const activeIndex = MOBILE_ITEMS.findIndex(item => page === item.key || (item.key === 'organizations' && page === 'org-dashboard'))
  const unreadCount = (notifications || []).filter(n => n.unread).length

  const clearAll = () => {
    if (onMarkAllRead) onMarkAllRead()
    else setNotifications(notifications.map(n => ({ ...n, unread: false })))
  }

  return (
    <div className="flex flex-col h-screen overflow-hidden" onClick={() => { setShowBell(false); setShowUser(false) }}>
      {/* Full-width topbar */}
      <header className="app-header relative flex items-center gap-2 sm:gap-4 px-3 sm:px-6 flex-shrink-0"
        style={{ background: 'var(--surface)', borderBottom: '1px solid var(--border)', height: 56, zIndex: 45 }}
        onClick={e => e.stopPropagation()}>
        <img src={logo} alt="MiniLikha" className="topbar-logo" style={{ height: 40, objectFit: 'contain' }} />
        <div className="flex-1" />

        {/* Search */}
        <SearchBox search={search} setSearch={setSearch} data={data} setPage={setPage} openOrg={openOrg} onSelectResult={onSelectSearchResult} />

        {/* Refresh / Sync */}
        {onRefresh && (
          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            title={refreshing ? 'Syncing latest data...' : 'Refresh & sync data'}
            aria-label="Refresh and sync data"
            className="flex items-center justify-center rounded-full flex-shrink-0 transition-colors"
            style={{
              width: 34,
              height: 34,
              background: 'var(--bg)',
              border: '1px solid var(--border)',
              color: 'var(--text-muted)',
              cursor: refreshing ? 'wait' : 'pointer',
              opacity: refreshing ? 0.7 : 1,
            }}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
              className={refreshing ? 'animate-spin' : ''}
            >
              <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
              <path d="M21 3v5h-5" />
            </svg>
          </button>
        )}

        <NotificationBell showBell={showBell} setShowBell={setShowBell} setShowUser={setShowUser} notifications={notifications}
          setNotifications={setNotifications} onMarkNotificationRead={onMarkNotificationRead} onDeleteNotification={onDeleteNotification} unreadCount={unreadCount} clearAll={clearAll} setPage={setPage} openNotification={openNotification} />

        <UserMenu account={account} showUser={showUser} setShowUser={setShowUser} setShowBell={setShowBell} avatar={avatar} setPage={setPage} setConfirmLogout={setConfirmLogout} />
      </header>

      {/* Body: sidebar + main */}
      <div className="flex flex-1 overflow-hidden">
        <aside className="sidebar flex-shrink-0 hidden sm:flex flex-col" aria-label="Sidebar">
          <nav className="sidebar-nav">
            {SIDEBAR_ITEMS.map((item, i) => {
              const isActive = page === item.key || (item.key === 'organizations' && page === 'org-dashboard')
              return (
                <button key={item.key} title={item.label} onClick={() => setPage(item.key)} aria-current={isActive ? 'page' : undefined} className="sidebar-item" style={{ '--i': i }}>
                  <span className="sidebar-icon"><NavIcon name={item.key} color="currentColor" /></span>
                  <span className="nav-label" style={{ '--i': i }}>{item.label}</span>
                </button>
              )
            })}
          </nav>
          <div className="sidebar-nav sidebar-foot">
            <button title="Sign Out" className="sidebar-item" style={{ '--i': SIDEBAR_ITEMS.length }} onClick={() => setConfirmLogout(true)}>
              <span className="sidebar-icon"><NavIcon name="logout" color="currentColor" /></span>
              <span className="nav-label" style={{ '--i': SIDEBAR_ITEMS.length }}>Sign Out</span>
            </button>
          </div>
        </aside>

        <main className="app-main flex-1 overflow-auto p-4 sm:p-6 pb-24 sm:pb-6">
          <div key={page} className="page-enter">{children}</div>
        </main>
      </div>
      {/* Mobile: sidebar items move to a bottom navigation bar */}
      <nav className="bottom-nav sm:hidden" aria-label="Main navigation" style={{ '--count': MOBILE_ITEMS.length }}>
        {activeIndex >= 0 && <span className="bn-indicator" aria-hidden="true" style={{ transform: `translateX(${activeIndex * 100}%)` }} />}
        {MOBILE_ITEMS.map((item, i) => {
          const isActive = i === activeIndex
          return (
            <button key={item.key} onClick={() => setPage(item.key)} className={isActive ? 'active' : ''} aria-current={isActive ? 'page' : undefined} aria-label={item.label}>
              <span key={isActive ? 'on' : 'off'} className="bn-icon"><NavIcon name={item.key} color={isActive ? 'var(--primary)' : 'var(--text-muted)'} /></span>
              <span className="bn-label">{SHORT_LABELS[item.key] || item.label}</span>
            </button>
          )
        })}
      </nav>

      {confirmLogout && <LogoutDialog onCancel={() => setConfirmLogout(false)} onConfirm={() => { setConfirmLogout(false); setPage('login') }} />}

      {toast && <Toast msg={toast.msg} type={toast.type} onClose={() => setToast(null)} />}
    </div>
  )
}
