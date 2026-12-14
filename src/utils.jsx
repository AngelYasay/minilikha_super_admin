import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

export const peso = (n) => `₱${Number(n || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export function pesoAxis(v) {
  const n = Number(v || 0)
  const abs = Math.abs(n)
  if (abs >= 1_000_000) return `₱${Number((n / 1_000_000).toFixed(1))}M`
  if (abs >= 10_000) return `₱${Number((n / 1000).toFixed(1))}k`
  return `₱${Math.round(n).toLocaleString('en-PH')}`
}

export function parseLocalDate(val) {
  if (!val) return null
  if (val instanceof Date) return isNaN(val.getTime()) ? null : val
  const s = String(val).trim()
  if (!s) return null
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
    return isNaN(d.getTime()) ? null : d
  }
  const d = new Date(s)
  return isNaN(d.getTime()) ? null : d
}

// Sales totals: count all non-cancelled transactions (matching the three organizations' dashboards)
export const taxRateFor = (orgs = [], name) => { const r = parseFloat(orgs.find(o => o.name === name)?.tax); return isNaN(r) ? 12 : r }
const isCountedSale = (t) => t.status !== 'Cancelled' && t.status !== 'Failed'
export const grossSales = (txs = []) => txs.reduce((s, t) => s + (isCountedSale(t) ? Number(t.amount || 0) : 0), 0)
const netAmount = (t, orgs) => (isCountedSale(t) ? Number(t.amount || 0) / (1 + taxRateFor(orgs, t.org) / 100) : 0)
export const netSales = (txs = [], orgs) => txs.reduce((s, t) => s + netAmount(t, orgs), 0)

export function OrgBadge({ name }) {
  const cls = name.toLowerCase().includes('bead') ? 'badge-bead'
    : name.toLowerCase().includes('crochet') ? 'badge-crochet' : 'badge-clay'
  return <span className={`${cls} px-2 py-0.5 rounded-full text-xs font-medium`}>{name}</span>
}

export function StatusBadge({ s }) {
  const map = {
    'Active': 'badge-active', 'Inactive': 'badge-inactive',
    'Success': 'badge-success', 'Pending': 'badge-pending', 'Cancelled': 'badge-cancelled', 'Failed': 'badge-failed',
    'Critical Low': 'badge-critical', 'Out of Stock': 'badge-out',
    'Low Stock': 'badge-low', 'Reorder Soon': 'badge-low', 'Sufficient': 'badge-sufficient',
    'In Stock': 'badge-sufficient',
  }
  return <span className={`${map[s] || 'badge-inactive'} px-2 py-0.5 rounded-full text-xs font-medium`}>{s}</span>
}

export function Toast({ msg, type, onClose }) {
  const bg = type === 'error' ? '#dc2626' : type === 'info' ? 'var(--primary)' : '#16a34a'
  const icon = type === 'error' ? '✕' : type === 'info' ? 'ℹ' : '✓'
  return (
    <div className="toast-anim" style={{
      position: 'fixed', bottom: 24, right: 24, zIndex: 100,
      maxWidth: 'calc(100vw - 32px)',
      background: bg,
      color: '#fff', padding: '12px 20px', borderRadius: 8,
      fontSize: 13, fontWeight: 500, display: 'flex', alignItems: 'center', gap: 10,
      boxShadow: '0 4px 16px rgba(0,0,0,0.2)'
    }}>
      {icon} {msg}
      <button onClick={onClose} style={{ marginLeft: 8, opacity: 0.7, background: 'none', border: 'none', color: '#fff', cursor: 'pointer' }}>✕</button>
    </div>
  )
}

export function Portal({ children }) {
  return createPortal(children, document.body)
}

export function ConfirmModal({ msg, onConfirm, onCancel }) {
  return createPortal(
    <div className="modal-overlay" onClick={onCancel}>
      <div className="card" style={{ width: 'min(380px, 94vw)', textAlign: 'center' }} onClick={e => e.stopPropagation()}>
        <div style={{ marginBottom: 12, display: 'flex', justifyContent: 'center' }}>
          <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#dc2626" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
            <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
            <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
          </svg>
        </div>
        <h3 className="font-bold text-base mb-2">Are you sure?</h3>
        <p className="text-sm mb-5" style={{ color: 'var(--text-muted)' }}>{msg}</p>
        <div className="flex gap-3 justify-center">
          <button className="btn-ghost" onClick={onCancel}>Cancel</button>
          <button className="btn-primary" style={{ background: '#dc2626' }} onClick={onConfirm}>Delete</button>
        </div>
      </div>
    </div>,
    document.body
  )
}

export function Pagination({ page, total, perPage, onChange }) {
  const totalPages = Math.ceil(total / perPage)
  if (totalPages <= 1) return null
  return (
    <div className="flex flex-wrap justify-between items-center gap-2 pt-3 text-xs" style={{ color: 'var(--text-muted)' }}>
      <span>Showing {(page - 1) * perPage + 1}–{Math.min(page * perPage, total)} of {total} items</span>
      <div className="flex flex-wrap gap-1 items-center">
        <button className="btn-ghost" style={{ padding: '4px 10px', fontSize: 12 }} disabled={page === 1} onClick={() => onChange(page - 1)}>← Prev</button>
        {Array.from({ length: totalPages }, (_, i) => i + 1).map(p => (
          <button key={p} onClick={() => onChange(p)}
            style={{ padding: '4px 10px', fontSize: 12, borderRadius: 4, border: 'none', cursor: 'pointer',
              background: p === page ? 'var(--primary)' : 'transparent', color: p === page ? '#fff' : 'inherit' }}>
            {p}
          </button>
        ))}
        <button className="btn-ghost" style={{ padding: '4px 10px', fontSize: 12 }} disabled={page === totalPages} onClick={() => onChange(page + 1)}>Next →</button>
      </div>
    </div>
  )
}

// One consistent icon family: 24×24 grid, 2px rounded strokes, identical optical size.
const NAV_PATHS = {
  dashboard: <><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /></>,
  organizations: <><path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z" /><path d="M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2" /><path d="M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2" /><path d="M10 6h4M10 10h4M10 14h4M10 18h4" /></>,
  products: <><path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z" /><path d="M3 6h18" /><path d="M16 10a4 4 0 0 1-8 0" /></>,
  inventory: <><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" /><path d="m3.3 7 8.7 5 8.7-5" /><path d="M12 22V12" /></>,
  transactions: <><rect x="2" y="5" width="20" height="14" rx="2" /><path d="M2 10h20" /><path d="M6 15h4" /></>,
  customers: <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" /></>,
  reports: <><path d="M3 3v18h18" /><path d="M18 17V9" /><path d="M13 17V5" /><path d="M8 17v-3" /></>,
  staff: <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="2" /><path d="M15 8h2M15 12h2" /><path d="M7 16a3 3 0 0 1 4 0" /></>,
  settings: <><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" /><circle cx="12" cy="12" r="3" /></>,
  logout: <><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="m16 17 5-5-5-5" /><path d="M21 12H9" /></>,
}

export function NavIcon({ name, color = 'currentColor', size = 20 }) {
  if (!NAV_PATHS[name]) return null
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0, display: 'block' }}>
      {NAV_PATHS[name]}
    </svg>
  )
}

export function ReportIcon({ type }) {
  const s = { width: 20, height: 20, stroke: 'var(--primary)', fill: 'none', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round', flexShrink: 0 }
  if (type === 'sales') return (
    <svg viewBox="0 0 24 24" style={s}><polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/></svg>
  )
  if (type === 'inventory') return (
    <svg viewBox="0 0 24 24" style={s}><rect x="9" y="2" width="6" height="4" rx="1"/><path d="M5 4H4a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-1"/><line x1="8" y1="11" x2="16" y2="11"/><line x1="8" y1="15" x2="14" y2="15"/></svg>
  )
  if (type === 'customers') return (
    <svg viewBox="0 0 24 24" style={s}><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
  )
  if (type === 'finance') return (
    <svg viewBox="0 0 24 24" style={s}><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>
  )
  return null
}

// Find a product's photo in the catalog (transactions may include "(+N more)", variation "(Pink)", "[Material: ...]", or "1x " prefixes)
export const productImage = (products = [], name, org) => {
  const raw = String(name || '').trim()
  if (!raw || !products.length) return ''

  const clean = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase()
  const noMore = raw.replace(/\s*\(\+\d+\s+more\)$/i, '').trim()
  const noQty = noMore.replace(/^\d+\s*x\s+/i, '').trim()
  const noBrackets = noQty.replace(/\s*\[[^\]]*\]\s*/g, ' ').trim()
  let stripped = noBrackets
  while (/\s*\([^()]*\)\s*$/.test(stripped)) {
    stripped = stripped.replace(/\s*\([^()]*\)\s*$/, '').trim()
  }

  const candidateSet = new Set([raw, noMore, noQty, noBrackets, stripped].map(clean).filter(Boolean))
  const scoped = org ? products.filter(p => p.org === org && p.image) : []
  const allWithImg = products.filter(p => p.image)

  for (const list of [scoped, allWithImg]) {
    const exact = list.find(p => candidateSet.has(clean(p.name)))
    if (exact?.image) return exact.image
  }

  // Fallback: match longest product name that is a prefix of the cleaned transaction product summary
  const baseLower = clean(stripped || noBrackets || noMore)
  for (const list of [scoped, allWithImg]) {
    let best = null
    for (const p of list) {
      const pName = clean(p.name)
      if (!pName || pName.length < 3) continue
      if (baseLower === pName || baseLower.startsWith(`${pName} `) || baseLower.startsWith(`${pName}(`) || baseLower.startsWith(`${pName}[`)) {
        if (!best || pName.length > clean(best.name).length) best = p
      }
    }
    if (best?.image) return best.image
  }

  return ''
}

export function ProductThumb({ src, name = '', size = 36 }) {
  const [broken, setBroken] = useState(false)
  useEffect(() => {
    setBroken(false)
  }, [src])
  const style = { width: size, height: size, borderRadius: Math.round(size / 3.6), flexShrink: 0, objectFit: 'cover', boxShadow: '0 0 0 1px color-mix(in srgb, var(--border) 70%, white)' }
  return src && !broken
    ? <img src={src} alt={name} loading="lazy" style={style} onError={() => setBroken(true)} />
    : <span aria-hidden="true" className="flex items-center justify-center text-xs font-bold" style={{ ...style, background: 'var(--primary-light)', color: 'var(--primary)' }}>{name.charAt(0).toUpperCase() || '?'}</span>
}

export function useFocusFlash(focus, type, clear) {
  useEffect(() => {
    if (!focus || focus.type !== type || !focus.id) return
    let cancelled = false
    let timerId = null
    let attempts = 0
    const target = `${type}:${focus.id}`

    const findAndFlash = () => {
      if (cancelled) return
      let el = null
      const nodes = document.querySelectorAll('[data-focus-id]')
      for (const node of nodes) {
        if (node.getAttribute('data-focus-id') === target) {
          el = node
          break
        }
      }
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' })
        if (el.__notifFlashTimer) clearTimeout(el.__notifFlashTimer)
        el.classList.remove('notif-flash')
        void el.offsetWidth
        el.classList.add('notif-flash')
        el.__notifFlashTimer = setTimeout(() => {
          el.classList.remove('notif-flash')
          delete el.__notifFlashTimer
        }, 3000)
        clear?.()
        return
      }
      attempts += 1
      if (attempts < 25) {
        timerId = setTimeout(findAndFlash, 60)
      } else {
        clear?.()
      }
    }

    timerId = setTimeout(findAndFlash, 0)
    return () => {
      cancelled = true
      if (timerId) clearTimeout(timerId)
    }
  }, [focus, type, clear])
}

export function useSwipeToDelete(onDelete, threshold = 72) {
  const [offsetX, setOffsetX] = useState(0)
  const [swiping, setSwiping] = useState(false)
  const startRef = useRef(null)
  const wasSwipedRef = useRef(false)
  const offsetRef = useRef(0)

  const reset = () => {
    startRef.current = null
    offsetRef.current = 0
    setSwiping(false)
    setOffsetX(0)
  }

  const onPointerDown = (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return
    if (e.target.closest('button, a, input, select, textarea, label')) return
    if (e.pointerType === 'mouse') e.preventDefault()
    startRef.current = { x: e.clientX, y: e.clientY, locked: null }
    wasSwipedRef.current = false
  }

  const onPointerMove = (e) => {
    const st = startRef.current
    if (!st) return
    const dx = e.clientX - st.x
    const dy = e.clientY - st.y
    if (!st.locked) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
      if (dx < -8 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        st.locked = 'x'
        setSwiping(true)
        try { e.currentTarget.setPointerCapture(e.pointerId) } catch {}
      } else {
        startRef.current = null
        return
      }
    }
    if (st.locked === 'x') {
      const clamped = Math.max(-130, Math.min(0, dx))
      offsetRef.current = clamped
      wasSwipedRef.current = clamped < -10
      setOffsetX(clamped)
    }
  }

  const onPointerEnd = (e) => {
    const st = startRef.current
    if (!st) return
    const finalOffset = offsetRef.current
    if (st.locked === 'x') {
      try { e.currentTarget.releasePointerCapture(e.pointerId) } catch {}
    }
    reset()
    if (finalOffset <= -threshold) {
      onDelete?.()
    }
  }

  const consumeSwipeClick = () => {
    if (!wasSwipedRef.current) return false
    wasSwipedRef.current = false
    return true
  }

  return {
    offsetX,
    swiping,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: onPointerEnd,
      onPointerCancel: onPointerEnd,
      onDragStart: (e) => e.preventDefault(),
    },
    consumeSwipeClick,
  }
}
