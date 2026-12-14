import { useEffect, useState } from 'react'
import { OrgBadge, StatusBadge, Pagination, ProductThumb, productImage, peso, grossSales, taxRateFor, Portal, ConfirmModal, useFocusFlash } from '../utils.jsx'
import { formatDate, resolveTimeZone, useAppSettings } from '../settings.js'
import { getReportDateKey, getReportDateParts } from '../reporting.js'

export default function Transactions({ transactions, setTransactions, orgs, products = [], customers = [], toast, invoicePrefix = 'ML-INV-', onRecordSale, onUpdateTxStatus, onDeleteTx, focus, clearFocus }) {
  const settings = useAppSettings()
  const timeZone = resolveTimeZone(settings?.timezone)
  const [filterOrg, setFilterOrg] = useState('All')
  const [filterStatus, setFilterStatus] = useState('All')
  const [filterPayment, setFilterPayment] = useState('All')
  const [filterCourier, setFilterCourier] = useState('All')
  const [filterLogistics, setFilterLogistics] = useState('All')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [sortOrder, setSortOrder] = useState('latest')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [showModal, setShowModal] = useState(false)
  const [detailTx, setDetailTx] = useState(null)
  const activeDetailTx = detailTx
    ? (transactions.find(t => (detailTx.uuid && t.uuid === detailTx.uuid) || String(t.id) === String(detailTx.id)) || detailTx)
    : null
  const [confirm, setConfirm] = useState(null)
  const PER_PAGE = 30

  const todayStr = () => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }
  const defaultOrg = orgs[0]?.name || ''
  const [form, setForm] = useState({
    org: defaultOrg,
    customer: '',
    date: todayStr(),
    payment: 'Cash',
    status: 'Success',
    lineItems: [{ productId: '', name: '', division: '', qty: 1, price: '' }],
  })

  const matchedTx = focus?.type === 'transactions' && focus.id
    ? transactions.find(tx => String(tx.id) === String(focus.id) || String(tx.uuid) === String(focus.id))
    : null
  const resolvedFocus = matchedTx ? { ...focus, id: String(matchedTx.id) } : focus

  useEffect(() => {
    if (focus?.type !== 'transactions' || !focus.id) return
    setFilterOrg('All')
    setFilterStatus('All')
    setFilterPayment('All')
    setFilterCourier('All')
    setFilterLogistics('All')
    setDateFrom('')
    setDateTo('')
    setSearch('')
    const idx = sortedTransactions.findIndex(tx => String(tx.id) === String(focus.id) || String(tx.uuid) === String(focus.id))
    if (idx >= 0) setPage(Math.floor(idx / PER_PAGE) + 1)
  }, [focus, transactions, sortOrder])

  useFocusFlash(resolvedFocus, 'transactions', clearFocus)

  const logisticsBadgeStyle = (status) => {
    const s = String(status || '').toLowerCase()
    if (['delivered', 'completed'].includes(s)) return { background: '#dcfce7', color: '#15803d' }
    if (['shipped', 'in transit', 'out for delivery', 'processing', 'preparing parcel', 'confirmed'].includes(s)) return { background: '#dbeafe', color: '#1d4ed8' }
    if (['cancelled', 'failed', 'returned'].includes(s)) return { background: '#fee2e2', color: '#b91c1c' }
    return { background: '#fef3c7', color: '#b45309' }
  }

  const normalizeLabel = (val) => {
    const s = String(val || '').trim().replace(/\s+/g, ' ')
    if (!s) return ''
    const lower = s.toLowerCase()
    if (lower === 'bank transfer') return 'Bank Transfer'
    if (lower === 'cash on delivery' || lower === 'cod') return 'Cash on Delivery'
    if (lower === 'gcash') return 'GCash'
    if (lower === 'maya') return 'Maya'
    if (lower === 'credit/debit card') return 'Credit/Debit Card'
    if (lower === 'store pickup') return 'Store Pickup'
    if (lower === 'pending') return 'Pending'
    if (lower === 'cancelled' || lower === 'canceled') return 'Cancelled'
    return s
  }

  const uniqueOptions = (items) => {
    const map = new Map()
    for (const raw of items) {
      const label = normalizeLabel(raw)
      if (!label) continue
      const key = label.toLowerCase()
      if (!map.has(key)) map.set(key, label)
    }
    return [...map.values()].sort((a, b) => a.localeCompare(b))
  }

  const paymentOptions = uniqueOptions(transactions.map(tx => tx.payment))
  const courierOptions = uniqueOptions(transactions.map(tx => tx.shippingMethod))
  const logisticsOptions = uniqueOptions(transactions.map(tx => tx.logisticsStatus))

  const txTimestamp = (tx) => {
    const d = Date.parse(String(tx.date || '').slice(0, 10))
    const c = Date.parse(tx.createdAt || '')
    return [Number.isFinite(d) ? d : (Number.isFinite(c) ? c : 0), Number.isFinite(c) ? c : 0]
  }

  const sortedTransactions = [...transactions].sort((a, b) => {
    const [ad, ac] = txTimestamp(a)
    const [bd, bc] = txTimestamp(b)
    if (sortOrder === 'oldest') {
      return ad !== bd ? ad - bd : ac - bc
    }
    return ac !== bc ? bc - ac : bd - ad
  })

  const hasActiveFilters = filterOrg !== 'All' || filterStatus !== 'All' || filterPayment !== 'All' || filterCourier !== 'All' || filterLogistics !== 'All' || Boolean(dateFrom) || Boolean(dateTo) || Boolean(search.trim())

  const resetFilters = () => {
    setFilterOrg('All')
    setFilterStatus('All')
    setFilterPayment('All')
    setFilterCourier('All')
    setFilterLogistics('All')
    setDateFrom('')
    setDateTo('')
    setSearch('')
    setPage(1)
  }

  const filtered = sortedTransactions.filter(tx => {
    const parts = getReportDateParts(tx.date, timeZone)
    const txDateKey = parts ? getReportDateKey(parts) : String(tx.date || '').slice(0, 10)
    return (
      (filterOrg === 'All' || tx.org === filterOrg) &&
      (filterStatus === 'All' || tx.status === filterStatus) &&
      (filterPayment === 'All' || normalizeLabel(tx.payment).toLowerCase() === filterPayment.toLowerCase()) &&
      (filterCourier === 'All' || normalizeLabel(tx.shippingMethod).toLowerCase() === filterCourier.toLowerCase()) &&
      (filterLogistics === 'All' || normalizeLabel(tx.logisticsStatus).toLowerCase() === filterLogistics.toLowerCase()) &&
      (!dateFrom || (txDateKey && txDateKey >= dateFrom)) &&
      (!dateTo || (txDateKey && txDateKey <= dateTo)) &&
      [tx.customer, tx.id, tx.product, tx.division, tx.payment, tx.shippingMethod, tx.trackingNumber, tx.logisticsStatus].join(' ').toLowerCase().includes(search.toLowerCase())
    )
  })
  const curPage = Math.min(page, Math.max(1, Math.ceil(filtered.length / PER_PAGE)))

  // Scorecard figures reflect active table filters
  const paid = filtered.filter(t => t.status === 'Success')
  const pending = filtered.filter(t => t.status === 'Pending')
  const cancelled = filtered.filter(t => t.status === 'Cancelled')
  const net = grossSales(filtered)
  const successRate = filtered.length ? Math.round(paid.length / filtered.length * 100) : 0
  const icon = (color, children) => <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{children}</svg>

  const orgProducts = products.filter(p => p.org === form.org)
  const rate = taxRateFor(orgs, form.org)
  const subtotal = form.lineItems.reduce((s, li) => s + (Number(li.qty) || 0) * (Number(li.price) || 0), 0)
  const taxAmount = subtotal * (rate / 100)
  const grandTotal = Math.round((subtotal + taxAmount) * 100) / 100

  const nextInvoiceId = () => {
    const prefix = invoicePrefix || 'ML-INV-'
    const maxNum = transactions.reduce((m, tx) => {
      const match = String(tx.id || '').match(/(\d+)$/)
      return match ? Math.max(m, parseInt(match[1], 10)) : m
    }, 0)
    return `${prefix}${String(maxNum + 1).padStart(4, '0')}`
  }

  const openAdd = () => {
    const oName = filterOrg !== 'All' ? filterOrg : (orgs[0]?.name || '')
    const firstProd = products.find(p => p.org === oName)
    setForm({
      org: oName,
      customer: customers[0]?.name || '',
      date: todayStr(),
      payment: 'Cash',
      status: 'Success',
      lineItems: [firstProd ? { productId: firstProd.id, name: firstProd.name, division: firstProd.category || '', qty: 1, price: firstProd.retail } : { productId: '', name: '', division: '', qty: 1, price: '' }],
    })
    setShowModal(true)
  }

  const updateLine = (idx, patch) => {
    setForm(f => ({
      ...f,
      lineItems: f.lineItems.map((li, i) => i === idx ? { ...li, ...patch } : li),
    }))
  }

  const pickProduct = (idx, prodId) => {
    const prod = orgProducts.find(p => String(p.id) === String(prodId))
    if (prod) {
      updateLine(idx, { productId: prod.id, name: prod.name, division: prod.category || '', price: prod.retail })
    } else {
      updateLine(idx, { productId: '', name: '', division: '', price: '' })
    }
  }

  const handleSave = async () => {
    if (!form.org) { toast?.({ msg: 'Please select an organization.', type: 'error' }); return }
    if (!form.customer.trim()) { toast?.({ msg: 'Customer name is required.', type: 'error' }); return }
    const validLines = form.lineItems.filter(li => li.name.trim() && Number(li.qty) > 0 && Number(li.price) >= 0)
    if (validLines.length === 0) { toast?.({ msg: 'Add at least one valid line item.', type: 'error' }); return }

    const totalQty = validLines.reduce((s, li) => s + Number(li.qty), 0)
    const first = validLines[0]
    const productSummary = validLines.length > 1 ? `${first.name} (+${validLines.length - 1} more)` : first.name
    const newTx = {
      ...(onRecordSale ? {} : { id: nextInvoiceId() }),
      org: form.org,
      customer: form.customer.trim(),
      date: form.date || todayStr(),
      payment: form.payment,
      status: form.status,
      product: productSummary,
      division: first.division || orgs.find(o => o.name === form.org)?.category || 'General',
      items: totalQty,
      subtotal: Math.round(subtotal * 100) / 100,
      taxRate: rate,
      taxAmount: Math.round(taxAmount * 100) / 100,
      amount: grandTotal,
      lineItems: validLines.map(li => ({
        productId: li.productId || null,
        name: li.name.trim(),
        division: li.division || '',
        qty: Number(li.qty),
        price: Number(li.price),
        lineTotal: Math.round(Number(li.qty) * Number(li.price) * 100) / 100,
      })),
    }

    let created = null
    if (onRecordSale) {
      created = await onRecordSale(newTx)
      if (!created) return
    } else if (setTransactions) {
      setTransactions([newTx, ...transactions])
    }
    toast?.({ msg: `Sale ${(typeof created === 'object' && created?.id) || newTx.id} recorded.`, type: 'success' })
    setShowModal(false)
  }

  const handleStatusChange = async (tx, status) => {
    if (onUpdateTxStatus) {
      const ok = await onUpdateTxStatus(tx.id, status)
      if (ok && detailTx?.id === tx.id) setDetailTx({ ...detailTx, status })
      if (ok) toast?.({ msg: `${tx.id} marked as ${status}.`, type: 'success' })
      return
    }
    if (setTransactions) {
      setTransactions(transactions.map(t => t.id === tx.id ? { ...t, status } : t))
    }
    if (detailTx?.id === tx.id) setDetailTx({ ...detailTx, status })
    toast?.({ msg: `${tx.id} marked as ${status}.`, type: 'success' })
  }

  const handleDelete = async (id) => {
    if (onDeleteTx) {
      const ok = await onDeleteTx(id)
      if (!ok) return
    } else if (setTransactions) {
      setTransactions(transactions.filter(t => t.id !== id))
    }
    if (detailTx?.id === id) setDetailTx(null)
    setConfirm(null)
    toast?.({ msg: 'Transaction deleted.', type: 'success' })
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-5">
        <div>
          <h1 className="page-title">Sales Management</h1>
        </div>
      </div>

      <div className="grid grid-cols-5 gap-3 mb-5">
        {[
          { label: 'TOTAL SALES', value: peso(net), sub: `From ${paid.length} successful sale${paid.length === 1 ? '' : 's'}`, color: '#22c55e', bg: '#dcfce7', icon: icon('#22c55e', <><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></>) },
          { label: 'AVG. ORDER VALUE', value: peso(paid.length ? net / paid.length : 0), sub: 'Per successful order', color: '#0ea5e9', bg: '#e0f2fe', icon: icon('#0ea5e9', <><line x1="12" y1="20" x2="12" y2="10"/><line x1="18" y1="20" x2="18" y2="4"/><line x1="6" y1="20" x2="6" y2="16"/></>) },
          { label: 'TRANSACTIONS', value: transactions.length.toLocaleString(), sub: `${cancelled.length} cancelled`, color: '#3b82f6', bg: '#dbeafe', icon: icon('#3b82f6', <><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></>) },
          { label: 'PENDING SALES', value: pending.length.toLocaleString(), sub: `${peso(pending.reduce((s, t) => s + t.amount, 0))} awaiting payment`, color: '#d97706', bg: '#fef3c7', icon: icon('#d97706', <><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></>) },
          { label: 'SUCCESS RATE', value: `${successRate}%`, sub: `${paid.length} of ${transactions.length} transactions`, color: '#e63976', bg: 'var(--tint)', icon: icon('#e63976', <polyline points="20 6 9 17 4 12"/>) },
        ].map(s => (
          <div key={s.label} className="stat-card min-w-0" style={{ padding: '12px 14px' }}>
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <div className="font-semibold truncate" style={{ fontSize: 10, letterSpacing: '0.03em', color: 'var(--text-muted)' }} title={s.label}>{s.label}</div>
              <div className="flex-shrink-0 [&>svg]:w-3.5 [&>svg]:h-3.5" style={{ background: s.bg, borderRadius: 7, padding: 5, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{s.icon}</div>
            </div>
            <div className="font-bold truncate" style={{ fontSize: 16, lineHeight: 1.3, color: s.color }} title={String(s.value)}>{s.value}</div>
            <div className="truncate mt-0.5" style={{ fontSize: 10.5, color: 'var(--text-muted)' }} title={s.sub}>{s.sub}</div>
          </div>
        ))}
      </div>

      <div className="flex gap-2 mb-4 flex-wrap items-center">
        <select style={{ width: 'auto', padding: '6px 12px', fontSize: 13 }} value={filterOrg} onChange={e => { setFilterOrg(e.target.value); setPage(1) }}>
          <option value="All">All Organizations</option>
          {orgs.map(o => <option key={o.id}>{o.name}</option>)}
        </select>
        <select style={{ width: 'auto', padding: '6px 12px', fontSize: 13 }} value={filterStatus} onChange={e => { setFilterStatus(e.target.value); setPage(1) }}>
          <option value="All">All Statuses</option>
          {['Success', 'Pending', 'Cancelled'].map(s => <option key={s}>{s}</option>)}
        </select>
        <select style={{ width: 'auto', padding: '6px 12px', fontSize: 13 }} value={filterPayment} onChange={e => { setFilterPayment(e.target.value); setPage(1) }}>
          <option value="All">All Payments</option>
          {paymentOptions.map(p => <option key={p}>{p}</option>)}
        </select>
        {courierOptions.length > 0 && (
          <select style={{ width: 'auto', padding: '6px 12px', fontSize: 13 }} value={filterCourier} onChange={e => { setFilterCourier(e.target.value); setPage(1) }}>
            <option value="All">All Couriers</option>
            {courierOptions.map(c => <option key={c}>{c}</option>)}
          </select>
        )}
        {logisticsOptions.length > 0 && (
          <select style={{ width: 'auto', padding: '6px 12px', fontSize: 13 }} value={filterLogistics} onChange={e => { setFilterLogistics(e.target.value); setPage(1) }}>
            <option value="All">All Logistics</option>
            {logisticsOptions.map(l => <option key={l}>{l}</option>)}
          </select>
        )}
        <input type="date" aria-label="From date" title="From date" style={{ width: 'auto', padding: '5px 10px', fontSize: 13 }} value={dateFrom} onChange={e => { setDateFrom(e.target.value); setPage(1) }} />
        <input type="date" aria-label="To date" title="To date" style={{ width: 'auto', padding: '5px 10px', fontSize: 13 }} value={dateTo} onChange={e => { setDateTo(e.target.value); setPage(1) }} />
        <select aria-label="Sort transactions" style={{ width: 'auto', padding: '6px 12px', fontSize: 13 }} value={sortOrder} onChange={e => { setSortOrder(e.target.value); setPage(1) }}>
          <option value="latest">Sort: Latest First</option>
          <option value="oldest">Sort: Oldest First</option>
        </select>
        {hasActiveFilters && (
          <button type="button" className="btn-ghost" style={{ padding: '6px 12px', fontSize: 12 }} onClick={resetFilters}>Clear</button>
        )}
        <div className="flex-1" />
        <input style={{ width: 'min(220px, 100%)' }} placeholder="Search sales ID, product, tracking..." value={search} onChange={e => { setSearch(e.target.value); setPage(1) }} />
      </div>

      <div className="card">
        <table>
          <thead><tr><th>SALES ID</th><th>PRODUCT NAME</th><th>DIVISION</th><th>CUSTOMER</th><th>DATE</th><th>ORGANIZATION</th><th>QTY</th><th>AMOUNT</th><th>PAYMENT METHOD</th><th>STATUS</th></tr></thead>
          <tbody>
            {filtered.slice((curPage - 1) * PER_PAGE, curPage * PER_PAGE).map(tx => (
              <tr key={tx.id} data-focus-id={`transactions:${tx.id}`} onClick={() => setDetailTx(tx)} style={{ cursor: 'pointer' }} title="Click to view transaction details">
                <td className="font-mono text-xs" style={{ color: 'var(--primary)', fontWeight: 600 }}>{tx.id}</td>
                <td><div className="flex items-center gap-2.5" style={{ maxWidth: 260 }}><ProductThumb src={productImage(products, tx.product, tx.org)} name={tx.product || ''} /><span className="font-medium text-sm truncate" title={tx.product || ''}>{tx.product || '—'}</span></div></td>
                <td className="text-xs">{tx.division || '—'}</td>
                <td className="text-sm">{tx.customer}</td>
                <td className="text-xs whitespace-nowrap">{formatDate(tx.date, settings)}</td>
                <td><OrgBadge name={tx.org} /></td>
                <td className="text-sm">{tx.items}</td>
                <td className="font-medium text-sm">{peso(tx.amount)}</td>
                <td className="text-xs whitespace-nowrap">{tx.payment || '—'}</td>
                <td><StatusBadge s={tx.status} /></td>
              </tr>
            ))}
            {filtered.length === 0 && <tr><td colSpan={10} style={{ textAlign: 'center', padding: 24, color: 'var(--text-muted)' }}>No transactions match your filters.</td></tr>}
          </tbody>
        </table>
        <Pagination page={curPage} total={filtered.length} perPage={PER_PAGE} onChange={setPage} />
      </div>

      {confirm && <ConfirmModal msg={`Delete transaction "${confirm.id}"?`} onConfirm={() => handleDelete(confirm.id)} onCancel={() => setConfirm(null)} />}

      {activeDetailTx && <Portal>
        <div className="modal-overlay" onClick={() => setDetailTx(null)}>
          <div className="card" style={{ width: 'min(600px, 94vw)', maxHeight: '90vh', overflowY: 'auto' }} onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-start gap-3 mb-4">
              <div className="min-w-0">
                <div className="font-mono text-xs font-semibold" style={{ color: 'var(--primary)' }}>{activeDetailTx.id}</div>
                <h2 className="font-bold text-lg">Transaction Details</h2>
              </div>
              <button onClick={() => setDetailTx(null)} style={{ fontSize: 20, color: 'var(--text-muted)', background: 'none', border: 'none', cursor: 'pointer', flexShrink: 0 }}>✕</button>
            </div>
            <div className="grid grid-cols-2 gap-3 p-3 rounded-xl mb-4" style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}>
              <div><div className="text-xs" style={{ color: 'var(--text-muted)' }}>Customer</div><div className="text-sm font-semibold" style={{ overflowWrap: 'anywhere' }}>{activeDetailTx.customer}</div></div>
              <div><div className="text-xs" style={{ color: 'var(--text-muted)' }}>Organization</div><div className="mt-0.5"><OrgBadge name={activeDetailTx.org} /></div></div>
              <div><div className="text-xs" style={{ color: 'var(--text-muted)' }}>Date</div><div className="text-sm">{formatDate(activeDetailTx.date, settings)}</div></div>
              <div><div className="text-xs" style={{ color: 'var(--text-muted)' }}>Payment Method</div><div className="text-sm">{activeDetailTx.payment || '—'}</div></div>
              <div><div className="text-xs" style={{ color: 'var(--text-muted)' }}>Status</div><div className="mt-0.5"><StatusBadge s={activeDetailTx.status} /></div></div>
              <div><div className="text-xs" style={{ color: 'var(--text-muted)' }}>Total Qty</div><div className="text-sm font-semibold">{activeDetailTx.items}</div></div>
            </div>
            <div className="mb-4">
              <div className="text-xs font-semibold mb-2" style={{ color: 'var(--text-muted)' }}>Logistics &amp; Fulfillment</div>
              <div className="grid grid-cols-2 gap-3 p-3 rounded-xl" style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}>
                <div>
                  <div className="text-xs" style={{ color: 'var(--text-muted)' }}>Courier / Shipping Method</div>
                  <div className="text-sm font-medium">{activeDetailTx.shippingMethod || '—'}</div>
                </div>
                <div>
                  <div className="text-xs" style={{ color: 'var(--text-muted)' }}>Logistics Status</div>
                  <div className="mt-0.5">
                    {activeDetailTx.logisticsStatus ? (
                      <span className="inline-block text-xs font-semibold px-2 py-0.5 rounded-full" style={logisticsBadgeStyle(activeDetailTx.logisticsStatus)}>
                        {activeDetailTx.logisticsStatus}
                      </span>
                    ) : <span className="text-sm">—</span>}
                  </div>
                </div>
                <div>
                  <div className="text-xs" style={{ color: 'var(--text-muted)' }}>Tracking Number</div>
                  <div className="text-sm font-mono font-medium" style={{ color: activeDetailTx.trackingNumber ? 'var(--primary)' : 'inherit', overflowWrap: 'anywhere' }}>
                    {activeDetailTx.trackingNumber || '—'}
                  </div>
                </div>
                <div>
                  <div className="text-xs" style={{ color: 'var(--text-muted)' }}>Shipping Fee</div>
                  <div className="text-sm font-medium">{peso(activeDetailTx.shippingFee || 0)}</div>
                </div>
                {activeDetailTx.deliveryDate && (
                  <div className="col-span-2">
                    <div className="text-xs" style={{ color: 'var(--text-muted)' }}>Delivery Date</div>
                    <div className="text-sm">{formatDate(activeDetailTx.deliveryDate, settings)}</div>
                  </div>
                )}
                <div className="col-span-2">
                  <div className="text-xs" style={{ color: 'var(--text-muted)' }}>Delivery Address</div>
                  <div className="text-sm" style={{ overflowWrap: 'anywhere' }}>{activeDetailTx.shippingAddress || '—'}</div>
                </div>
                {activeDetailTx.deliveryNotes && (
                  <div className="col-span-2">
                    <div className="text-xs" style={{ color: 'var(--text-muted)' }}>Delivery Notes</div>
                    <div className="text-sm" style={{ overflowWrap: 'anywhere' }}>{activeDetailTx.deliveryNotes}</div>
                  </div>
                )}
              </div>
            </div>
            <div className="mb-4">
              <div className="text-xs font-semibold mb-2" style={{ color: 'var(--text-muted)' }}>Line Items</div>
              <div className="table-wrap">
                <table className="table-soft">
                  <thead>
                    <tr>
                      <th>Item</th>
                      <th style={{ textAlign: 'right', width: 52 }}>Qty</th>
                      <th style={{ textAlign: 'right', width: 96 }}>Unit Price</th>
                      <th style={{ textAlign: 'right', width: 96 }}>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(activeDetailTx.lineItems?.length ? activeDetailTx.lineItems : [{ name: activeDetailTx.product, qty: activeDetailTx.items, price: activeDetailTx.items ? activeDetailTx.amount / activeDetailTx.items : activeDetailTx.amount, lineTotal: activeDetailTx.amount }]).map((li, i) => (
                      <tr key={i}>
                        <td className="text-sm font-medium" style={{ whiteSpace: 'normal', overflowWrap: 'anywhere', lineHeight: 1.4 }}>{li.name}</td>
                        <td className="text-xs whitespace-nowrap" style={{ textAlign: 'right', verticalAlign: 'top' }}>{li.qty}</td>
                        <td className="text-xs whitespace-nowrap" style={{ textAlign: 'right', verticalAlign: 'top' }}>{peso(li.price)}</td>
                        <td className="text-xs font-semibold whitespace-nowrap" style={{ textAlign: 'right', verticalAlign: 'top' }}>{peso(li.lineTotal ?? li.qty * li.price)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            {(() => {
              const grandTotalVal = Number(activeDetailTx.amount || 0)
              const shippingVal = Number(activeDetailTx.shippingFee || 0)
              const discountVal = Number(activeDetailTx.discountAmount || 0)
              const lineItemsSum = (activeDetailTx.lineItems || []).reduce((s, li) => s + Number(li.lineTotal ?? li.total ?? (Number(li.qty || 1) * Number(li.price || 0))), 0)
              const subtotalVal = Number(activeDetailTx.subtotal || 0) > 0
                ? Number(activeDetailTx.subtotal)
                : (lineItemsSum > 0 ? lineItemsSum : Math.max(0, grandTotalVal - shippingVal + discountVal))
              const explicitVat = Math.max(0, Math.round((grandTotalVal - subtotalVal - shippingVal + discountVal) * 100) / 100)
              const vatableSalesVal = explicitVat > 0
                ? Math.max(0, Math.round((grandTotalVal - explicitVat) * 100) / 100)
                : Math.round((grandTotalVal / 1.12) * 100) / 100
              const vatVal = explicitVat > 0
                ? explicitVat
                : Math.max(0, Math.round((grandTotalVal - vatableSalesVal) * 100) / 100)

              return (
                <div className="flex flex-col gap-1 p-3 rounded-xl text-sm" style={{ background: 'var(--tint)' }}>
                  <div className="flex justify-between"><span style={{ color: 'var(--text-muted)' }}>Subtotal</span><span>{peso(subtotalVal)}</span></div>
                  {shippingVal > 0 && (
                    <div className="flex justify-between"><span style={{ color: 'var(--text-muted)' }}>Shipping Fee</span><span>{peso(shippingVal)}</span></div>
                  )}
                  {discountVal > 0 && (
                    <div className="flex justify-between"><span style={{ color: 'var(--text-muted)' }}>Discount</span><span style={{ color: '#15803d' }}>-{peso(discountVal)}</span></div>
                  )}
                  <div className="flex justify-between"><span style={{ color: 'var(--text-muted)' }}>VAT (12%)</span><span>{peso(vatVal)}</span></div>
                  <div className="flex justify-between font-bold text-base pt-1" style={{ borderTop: '1px solid var(--border)' }}><span>Grand Total</span><span style={{ color: 'var(--primary)' }}>{peso(grandTotalVal)}</span></div>
                  <div className="flex justify-between text-xs pt-1" style={{ borderTop: '1px dashed var(--border)', color: 'var(--text-muted)' }}><span>Vatable Sales (Sales excl. VAT)</span><span>{peso(vatableSalesVal)}</span></div>
                </div>
              )
            })()}
            <div className="flex justify-end gap-2 mt-4">
              <button className="btn-ghost" onClick={() => setDetailTx(null)}>Close</button>
            </div>
          </div>
        </div>
      </Portal>}

      {showModal && <Portal>
        <div className="modal-overlay" onClick={() => setShowModal(false)}>
          <div className="card" style={{ width: 'min(640px, 95vw)', maxHeight: '90vh', overflowY: 'auto' }} onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-center mb-4">
              <div>
                <h2 className="font-bold text-lg">Record New Sale</h2>
                <div className="font-mono text-xs" style={{ color: 'var(--primary)' }}>Invoice: {nextInvoiceId()}</div>
              </div>
              <button onClick={() => setShowModal(false)} style={{ fontSize: 20, color: 'var(--text-muted)', background: 'none', border: 'none', cursor: 'pointer' }}>✕</button>
            </div>
            <div className="grid grid-cols-2 gap-3 mb-3">
              <div>
                <label className="block text-xs mb-1 font-medium">Organization *</label>
                <select value={form.org} onChange={e => setForm({ ...form, org: e.target.value, lineItems: [{ productId: '', name: '', division: '', qty: 1, price: '' }] })}>
                  {orgs.map(o => <option key={o.id}>{o.name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs mb-1 font-medium">Customer *</label>
                <input list="customer-suggestions" value={form.customer} onChange={e => setForm({ ...form, customer: e.target.value })} placeholder="Customer name or walk-in" />
                <datalist id="customer-suggestions">
                  {customers.map(c => <option key={c.id} value={c.name} />)}
                </datalist>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-3 mb-4">
              <div>
                <label className="block text-xs mb-1 font-medium">Date</label>
                <input type="date" value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} />
              </div>
              <div>
                <label className="block text-xs mb-1 font-medium">Payment Method</label>
                <select value={form.payment} onChange={e => setForm({ ...form, payment: e.target.value })}>
                  {['Cash', 'GCash', 'Maya', 'Bank Transfer', 'Card'].map(m => <option key={m}>{m}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs mb-1 font-medium">Status</label>
                <select value={form.status} onChange={e => setForm({ ...form, status: e.target.value })}>
                  {['Success', 'Pending', 'Cancelled'].map(s => <option key={s}>{s}</option>)}
                </select>
              </div>
            </div>

            <div className="mb-3">
              <div className="flex justify-between items-center mb-2">
                <label className="text-xs font-semibold">Line Items</label>
                <button type="button" className="chip" onClick={() => setForm({ ...form, lineItems: [...form.lineItems, { productId: '', name: '', division: '', qty: 1, price: '' }] })}>+ Add Line Item</button>
              </div>
              <div className="flex flex-col gap-2">
                {form.lineItems.map((li, idx) => (
                  <div key={idx} className="grid gap-2 items-end tx-line-row" style={{ gridTemplateColumns: orgProducts.length ? '1.3fr 1.2fr 0.6fr 0.9fr auto' : '2fr 0.7fr 1fr auto' }}>
                    {orgProducts.length > 0 && (
                      <div>
                        <label className="block text-xs mb-1" style={{ color: 'var(--text-muted)' }}>Catalog Product</label>
                        <select value={li.productId} onChange={e => pickProduct(idx, e.target.value)}>
                          <option value="">Custom item...</option>
                          {orgProducts.map(p => <option key={p.id} value={p.id}>{p.name} ({peso(p.retail)})</option>)}
                        </select>
                      </div>
                    )}
                    <div>
                      <label className="block text-xs mb-1" style={{ color: 'var(--text-muted)' }}>Item Name *</label>
                      <input value={li.name} onChange={e => updateLine(idx, { name: e.target.value })} placeholder="Product name" />
                    </div>
                    <div>
                      <label className="block text-xs mb-1" style={{ color: 'var(--text-muted)' }}>Qty</label>
                      <input type="number" min="1" value={li.qty} onChange={e => updateLine(idx, { qty: e.target.value })} />
                    </div>
                    <div>
                      <label className="block text-xs mb-1" style={{ color: 'var(--text-muted)' }}>Price (₱)</label>
                      <input type="number" min="0" step="0.01" value={li.price} onChange={e => updateLine(idx, { price: e.target.value })} placeholder="0.00" />
                    </div>
                    {form.lineItems.length > 1 && (
                      <button type="button" onClick={() => setForm({ ...form, lineItems: form.lineItems.filter((_, j) => j !== idx) })}
                        style={{ color: '#dc2626', padding: '8px 6px', background: 'none', border: 'none', cursor: 'pointer' }} aria-label="Remove line">✕</button>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="p-3 rounded-xl mb-4 text-sm" style={{ background: 'var(--tint)' }}>
              <div className="flex justify-between"><span style={{ color: 'var(--text-muted)' }}>Subtotal</span><span>{peso(subtotal)}</span></div>
              <div className="flex justify-between"><span style={{ color: 'var(--text-muted)' }}>Tax ({rate}% for {form.org})</span><span>{peso(taxAmount)}</span></div>
              <div className="flex justify-between font-bold text-base pt-1" style={{ borderTop: '1px solid var(--border)' }}><span>Total</span><span style={{ color: 'var(--primary)' }}>{peso(grandTotal)}</span></div>
            </div>

            <div className="flex justify-end gap-3">
              <button className="btn-ghost" onClick={() => setShowModal(false)}>Cancel</button>
              <button className="btn-primary" onClick={handleSave}>Create Sale</button>
            </div>
          </div>
        </div>
      </Portal>}
    </div>
  )
}
