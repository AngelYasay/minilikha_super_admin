import { useEffect, useMemo, useState } from 'react'
import { OrgBadge, StatusBadge, Pagination, Portal, peso, useFocusFlash } from '../utils.jsx'
import { downloadCSV } from '../ReportPreview.jsx'
import { formatDate, useAppSettings } from '../settings.js'

export default function Customers({ customers, orgs, toast, transactions = [], focus, clearFocus }) {
  const settings = useAppSettings()
  const [search, setSearch] = useState('')
  const [filterOrg, setFilterOrg] = useState('All')
  const [filterOrders, setFilterOrders] = useState('All')
  const [filterPeriod, setFilterPeriod] = useState('All')
  const [sortOrder, setSortOrder] = useState('latest')
  const [viewItem, setViewItem] = useState(null)
  const [page, setPage] = useState(1)
  const PER_PAGE = 30

  useEffect(() => {
    if (focus?.type !== 'customers' || !focus.id) return
    setFilterOrg('All')
    setFilterOrders('All')
    setFilterPeriod('All')
    setSearch('')
    setPage(1)
  }, [focus])

  useFocusFlash(focus, 'customers', clearFocus)

  const normalizeName = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase()

  const txIndex = useMemo(() => {
    const byId = new Map()
    const byName = new Map()
    for (const t of transactions) {
      if (t.customerId) {
        const key = String(t.customerId)
        const list = byId.get(key) || []
        list.push(t)
        byId.set(key, list)
      }
      const nameKey = normalizeName(t.customer)
      if (nameKey) {
        const list = byName.get(nameKey) || []
        list.push(t)
        byName.set(nameKey, list)
      }
    }
    return { byId, byName }
  }, [transactions])

  const getCustomerTransactions = (c, orgScope = 'All') => {
    if (!c) return []
    const unique = new Map()
    for (const t of txIndex.byId.get(String(c.id)) || []) {
      if (orgScope === 'All' || t.org === orgScope) unique.set(String(t.uuid || t.id), t)
    }
    for (const t of txIndex.byName.get(normalizeName(c.name)) || []) {
      if (orgScope === 'All' || t.org === orgScope) unique.set(String(t.uuid || t.id), t)
    }
    return [...unique.values()]
  }

  const getCustomerStats = (c) => {
    const txList = getCustomerTransactions(c, filterOrg)
    if (filterOrg !== 'All') {
      const orders = txList.length
      const total = txList
        .filter(t => t.status !== 'Cancelled' && t.status !== 'Failed')
        .reduce((s, t) => s + Number(t.amount || 0), 0)
      return { txList, orders, total }
    }
    return {
      txList,
      orders: Math.max(Number(c.orders || 0), txList.length),
      total: Number(c.total || 0),
    }
  }

  const txDateMs = (t) => {
    const d = Date.parse(String(t?.date || '').slice(0, 10))
    if (Number.isFinite(d)) return d
    const c = Date.parse(t?.createdAt || '')
    return Number.isFinite(c) ? c : null
  }

  const getCustomerLastOrderInfo = (c) => {
    const { txList } = getCustomerStats(c)
    let latestMs = null
    let latestLabel = ''
    for (const t of txList) {
      const ms = txDateMs(t)
      if (ms !== null && (latestMs === null || ms > latestMs)) {
        latestMs = ms
        latestLabel = t.date || t.createdAt || ''
      }
    }
    if (latestMs !== null) {
      return { ms: latestMs, label: latestLabel, txCount: txList.length }
    }
    if (filterOrg !== 'All') {
      return { ms: null, label: '', txCount: txList.length }
    }
    const orders = Number(c?.orders || 0)
    const raw = String(c?.last || '').trim()
    if (orders > 0 && raw && raw.toLowerCase() !== 'never' && raw !== '—') {
      if (raw.toLowerCase() === 'today') {
        const now = new Date()
        return { ms: new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime(), label: raw, txCount: 0 }
      }
      const parsed = Date.parse(raw)
      if (Number.isFinite(parsed)) {
        return { ms: parsed, label: raw, txCount: 0 }
      }
    }
    return { ms: null, label: '', txCount: txList.length }
  }

  const nowMs = Date.now()
  const startOfYearMs = new Date(new Date().getFullYear(), 0, 1).getTime()

  const hasActiveFilters = filterOrg !== 'All' || filterOrders !== 'All' || filterPeriod !== 'All' || Boolean(search.trim())

  const resetFilters = () => {
    setFilterOrg('All')
    setFilterOrders('All')
    setFilterPeriod('All')
    setSearch('')
    setPage(1)
  }

  const filtered = customers
    .filter(c => {
      const info = getCustomerLastOrderInfo(c)
      const { orders, total } = getCustomerStats(c)
      const dateMs = info.ms
      const matchesOrders =
        filterOrders === 'All' ||
        (filterOrders === 'has_orders' && orders > 0) ||
        (filterOrders === 'repeat' && orders >= 2) ||
        (filterOrders === 'vip' && total >= 2000) ||
        (filterOrders === 'no_orders' && orders === 0)
      const matchesPeriod =
        filterPeriod === 'All' ||
        (dateMs !== null && (
          (filterPeriod === '30d' && (nowMs - dateMs) <= 30 * 86400000) ||
          (filterPeriod === '90d' && (nowMs - dateMs) <= 90 * 86400000) ||
          (filterPeriod === 'year' && dateMs >= startOfYearMs)
        ))
      const q = search.toLowerCase()
      const matchesSearch =
        (c.name || '').toLowerCase().includes(q) ||
        (c.email || '').toLowerCase().includes(q) ||
        (c.phone || '').toLowerCase().includes(q)
      return (filterOrg === 'All' || (c.orgs || []).includes(filterOrg)) && matchesOrders && matchesPeriod && matchesSearch
    })
    .sort((a, b) => {
      const am = getCustomerLastOrderInfo(a).ms
      const bm = getCustomerLastOrderInfo(b).ms
      if (am === null && bm === null) return 0
      if (am === null) return 1
      if (bm === null) return -1
      return sortOrder === 'oldest' ? am - bm : bm - am
    })
  const pageCount = Math.max(1, Math.ceil(filtered.length / PER_PAGE))
  const curPage = Math.min(page, pageCount)
  const paged = filtered.slice((curPage - 1) * PER_PAGE, curPage * PER_PAGE)

  const handleExport = () => {
    if (!filtered.length) { toast({ msg: 'No customers to export.', type: 'error' }); return }
    downloadCSV(
      'minilikha-customers.csv',
      ['Customer ID', 'Name', 'Email', 'Phone', 'Organizations', 'Total Orders', 'Total Spent', 'Last Order'],
      filtered.map(c => {
        const lastInfo = getCustomerLastOrderInfo(c)
        const stats = getCustomerStats(c)
        return [`CUS-${String(customers.indexOf(c) + 1).padStart(3, '0')}`, c.name, c.email, c.phone, (c.orgs || []).join('; '), stats.orders, stats.total, lastInfo.label ? formatDate(lastInfo.label, settings) : '—']
      })
    )
    toast({ msg: 'Customers CSV downloaded.', type: 'success' })
  }

  const customerTx = viewItem
    ? getCustomerTransactions(viewItem).sort((a, b) => {
        const ad = txDateMs(a) || 0
        const bd = txDateMs(b) || 0
        return sortOrder === 'oldest' ? ad - bd : bd - ad
      })
    : []

  return (
    <div>
      <div className="flex items-center justify-between mb-5">
        <div>
          <h1 className="page-title">Customer Management</h1>
        </div>
        <div className="flex gap-2">
          <button className="btn-ghost text-xs" onClick={handleExport}>Export CSV</button>
        </div>
      </div>

      <div className="flex flex-wrap gap-2 mb-4 items-center">
        <select style={{ width: 'auto', padding: '6px 12px', fontSize: 13 }} value={filterOrg} onChange={e => { setFilterOrg(e.target.value); setPage(1) }}>
          <option value="All">Organization: All</option>
          {orgs.map(o => <option key={o.id}>{o.name}</option>)}
        </select>
        <select style={{ width: 'auto', padding: '6px 12px', fontSize: 13 }} value={filterOrders} onChange={e => { setFilterOrders(e.target.value); setPage(1) }}>
          <option value="All">Orders: All</option>
          <option value="has_orders">Has Orders (1+)</option>
          <option value="repeat">Repeat Buyers (2+)</option>
          <option value="vip">High Value (₱2,000+)</option>
          <option value="no_orders">No Orders (0)</option>
        </select>
        <select style={{ width: 'auto', padding: '6px 12px', fontSize: 13 }} value={filterPeriod} onChange={e => { setFilterPeriod(e.target.value); setPage(1) }}>
          <option value="All">Last Order: All Time</option>
          <option value="30d">Last 30 Days</option>
          <option value="90d">Last 90 Days</option>
          <option value="year">This Year</option>
        </select>
        <select aria-label="Sort customers" style={{ width: 'auto', padding: '6px 12px', fontSize: 13 }} value={sortOrder} onChange={e => { setSortOrder(e.target.value); setPage(1) }}>
          <option value="latest">Sort: Latest First</option>
          <option value="oldest">Sort: Oldest First</option>
        </select>
        {hasActiveFilters && (
          <button type="button" className="btn-ghost" style={{ padding: '6px 12px', fontSize: 12 }} onClick={resetFilters}>Clear</button>
        )}
        <div className="flex-1" />
        <input style={{ width: 'min(240px, 100%)' }} placeholder="Search name, email, or phone..." value={search} onChange={e => { setSearch(e.target.value); setPage(1) }} />
      </div>

      <div className="card">
        <table>
          <thead><tr><th>CUSTOMER ID</th><th>CUSTOMER NAME</th><th>EMAIL</th><th>CONTACT NUMBER</th><th>ORGANIZATIONS</th><th>TOTAL ORDERS</th><th>TOTAL SPENT</th><th>LAST ORDER</th></tr></thead>
          <tbody>
            {paged.map((c) => {
              const lastInfo = getCustomerLastOrderInfo(c)
              const stats = getCustomerStats(c)
              return (
                <tr key={c.id} data-focus-id={`customers:${c.id}`} onClick={() => setViewItem(c)} style={{ cursor: 'pointer' }} title="Click to view customer details & order history">
                  <td className="font-mono text-xs whitespace-nowrap" style={{ color: 'var(--primary)', fontWeight: 600 }}>CUS-{String(customers.indexOf(c) + 1).padStart(3, '0')}</td>
                  <td className="font-medium text-sm">{c.name}</td>
                  <td className="text-xs">{c.email || '—'}</td>
                  <td className="text-xs">{c.phone || '—'}</td>
                  <td><div className="flex flex-wrap gap-1">{[...new Set(c.orgs || [])].map(o => <OrgBadge key={o} name={o} />)}</div></td>
                  <td className="text-sm">{stats.orders}</td>
                  <td className="text-sm font-medium">{peso(stats.total)}</td>
                  <td className="text-xs whitespace-nowrap">{lastInfo.label ? formatDate(lastInfo.label, settings) : '—'}</td>
                </tr>
              )
            })}
            {filtered.length === 0 && <tr><td colSpan={8} style={{ textAlign: 'center', padding: 24, color: 'var(--text-muted)' }}>No customers found.</td></tr>}
          </tbody>
        </table>
        <Pagination page={curPage} total={filtered.length} perPage={PER_PAGE} onChange={setPage} />
      </div>

      {viewItem && <Portal>
        <div className="modal-overlay" onClick={() => setViewItem(null)}>
          <div className="card" style={{ width: 'min(520px, 94vw)', maxHeight: '88vh', overflowY: 'auto' }} onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-start mb-4">
              <div>
                <h2 className="font-bold text-lg">{viewItem.name}</h2>
                <div className="font-mono text-xs" style={{ color: 'var(--primary)' }}>CUS-{String(customers.indexOf(viewItem) + 1).padStart(3, '0')}</div>
              </div>
              <button onClick={() => setViewItem(null)} style={{ fontSize: 20, color: 'var(--text-muted)', background: 'none', border: 'none', cursor: 'pointer' }}>✕</button>
            </div>
            <div className="grid grid-cols-2 gap-3 mb-4 p-3 rounded-xl" style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}>
              <div><div className="text-xs" style={{ color: 'var(--text-muted)' }}>Email</div><div className="text-sm font-medium" style={{ overflowWrap: 'anywhere' }}>{viewItem.email || '—'}</div></div>
              <div><div className="text-xs" style={{ color: 'var(--text-muted)' }}>Phone</div><div className="text-sm font-medium">{viewItem.phone || '—'}</div></div>
              <div><div className="text-xs" style={{ color: 'var(--text-muted)' }}>Total Orders</div><div className="text-sm font-semibold">{viewItem.orders}</div></div>
              <div><div className="text-xs" style={{ color: 'var(--text-muted)' }}>Total Spent</div><div className="text-sm font-semibold">{peso(viewItem.total)}</div></div>
            </div>
            <div className="mb-4">
              <div className="text-xs font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>Linked Organizations</div>
              <div className="flex flex-wrap gap-1.5">{(viewItem.orgs || []).length ? viewItem.orgs.map(o => <OrgBadge key={o} name={o} />) : <span className="text-xs" style={{ color: 'var(--text-muted)' }}>None assigned</span>}</div>
            </div>
            <div>
              <div className="text-xs font-semibold mb-2" style={{ color: 'var(--text-muted)' }}>Order History ({customerTx.length})</div>
              {customerTx.length === 0 ? (
                <p className="text-xs py-3" style={{ color: 'var(--text-muted)' }}>No recorded transactions for this customer yet.</p>
              ) : (
                <div className="table-wrap">
                  <table className="table-soft">
                    <thead><tr><th>Invoice</th><th>Date</th><th>Organization</th><th>Status</th><th style={{ textAlign: 'right' }}>Amount</th></tr></thead>
                    <tbody>
                      {customerTx.map(tx => (
                        <tr key={tx.uuid || tx.id}>
                          <td className="font-mono text-xs whitespace-nowrap">{tx.id}</td>
                          <td className="text-xs whitespace-nowrap">{formatDate(tx.date, settings)}</td>
                          <td><OrgBadge name={tx.org} /></td>
                          <td><StatusBadge s={tx.status} /></td>
                          <td className="text-xs font-semibold whitespace-nowrap" style={{ textAlign: 'right' }}>{peso(tx.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 mt-5">
              <button className="btn-ghost" onClick={() => setViewItem(null)}>Close</button>
            </div>
          </div>
        </div>
      </Portal>}
    </div>
  )
}
