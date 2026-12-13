import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ResponsiveContainer,
  RadialBarChart,
  RadialBar,
  PolarAngleAxis,
} from 'recharts'
import { StatusBadge, OrgBadge, ReportIcon, ProductThumb, Pagination, peso, netSales, productImage } from '../utils.jsx'
import ReportPreview, { buildReport } from '../ReportPreview.jsx'
import { ORG_HEX } from './OrgSection.jsx'
import { PageHeader, CardHead, Icon, KpiCard } from '../ui.jsx'
import { reportsApi } from '../api/resources.js'
import { formatDate, resolveTimeZone, useAppSettings } from '../settings.js'
import {
  buildSalesBuckets,
  getPreviousReportPeriod,
  getReportDateKey,
  getReportDateParts,
  getReportPeriodOptions,
  getReportPeriodRange,
  isTransactionInPeriod,
} from '../reporting.js'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const FULL_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']
const PERIOD_MODES = [['year', 'Year'], ['quarter', 'Quarter'], ['month', 'Month'], ['day', 'Day']]
const MODE_LABELS = { day: 'Day', month: 'Month', quarter: 'Quarter', year: 'Year' }

function dateParts(value, settings) {
  return getReportDateParts(value, resolveTimeZone(settings?.timezone))
}

const dateKey = getReportDateKey

function formatReportDate(value, settings) {
  const parts = dateParts(value, settings)
  return parts ? formatDate(`${dateKey(parts)}T12:00:00Z`, settings) : formatDate(value, settings)
}

function formatPeriodLabel(period, settings) {
  if (!period) return 'All Time'
  if (period.mode === 'day') return formatReportDate(dateKey(period), settings)
  if (period.mode === 'month') return `${FULL_MONTHS[period.month]} ${period.year}`
  if (period.mode === 'quarter') return `Q${Math.floor(period.month / 3) + 1} ${period.year}`
  return `${period.year}`
}

function isTxInPeriod(tx, period, settings) {
  return isTransactionInPeriod(tx, period, resolveTimeZone(settings?.timezone))
}

function PeriodPicker({ value, transactions, settings, onChange, onReset }) {
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState(null)
  const [draft, setDraft] = useState(null)
  const [cursor, setCursor] = useState({ year: 2020, month: 0 })
  const ref = useRef(null)
  const timezone = resolveTimeZone(settings?.timezone)
  const years = useMemo(
    () => getReportPeriodOptions(transactions, 'year', timezone).map(option => Number(option.value)),
    [transactions, timezone]
  )
  const salesDays = useMemo(() => {
    const keys = new Set()
    transactions.forEach(transaction => {
      const date = dateParts(transaction.date, settings)
      if (date) keys.add(dateKey(date))
    })
    return keys
  }, [transactions, settings])
  const salesMonths = useMemo(() => {
    const keys = new Set()
    transactions.forEach(transaction => {
      const date = dateParts(transaction.date, settings)
      if (date) keys.add(`${date.year}-${String(date.month).padStart(2, '0')}`)
    })
    return keys
  }, [transactions, settings])
  const latest = useMemo(() => {
    return transactions
      .map(transaction => dateParts(transaction.date, settings))
      .filter(Boolean)
      .reduce((latestDate, date) => !latestDate || dateKey(date) > dateKey(latestDate) ? date : latestDate, null)
      || dateParts(new Date(), settings)
  }, [transactions, settings])
  const latestKey = dateKey(latest)
  const firstYear = years[0] || 2020
  const firstWeekday = new Date(cursor.year, cursor.month, 1).getDay()
  const daysInMonth = new Date(cursor.year, cursor.month + 1, 0).getDate()

  useEffect(() => {
    if (!open) return undefined
    const close = event => {
      if (event.type === 'keydown' && event.key === 'Escape') setOpen(false)
      if (event.type === 'mousedown' && ref.current && !ref.current.contains(event.target)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])

  const begin = () => {
    if (open) {
      setOpen(false)
      return
    }
    const seed = value || latest
    setDraft({ year: seed.year, month: seed.month, day: seed.day })
    setCursor({ year: seed.year, month: seed.month })
    setMode(null)
    setOpen(true)
  }
  const chooseMode = nextMode => {
    setMode(nextMode)
    if (nextMode === 'quarter') {
      setDraft(current => ({ ...current, month: Math.floor(current.month / 3) * 3 }))
    }
    if (nextMode === 'month') {
      setDraft(current => {
        const availableMonths = Array.from({ length: 12 }, (_, month) => month)
          .filter(month => salesMonths.has(`${current.year}-${String(month).padStart(2, '0')}`))
        return { ...current, month: availableMonths.includes(current.month) ? current.month : availableMonths[0] }
      })
    }
  }
  const chooseYear = year => {
    setDraft(current => {
      const availableMonths = Array.from({ length: 12 }, (_, month) => month)
        .filter(month => salesMonths.has(`${year}-${String(month).padStart(2, '0')}`))
      const month = mode === 'month' && !availableMonths.includes(current.month)
        ? availableMonths[0]
        : current.month
      return { ...current, year, month }
    })
    setCursor(current => ({ ...current, year }))
  }
  const chooseMonth = month => {
    setDraft(current => ({ ...current, month }))
    setCursor(current => ({ ...current, month }))
  }
  const apply = () => {
    if (!mode || !draft) return
    const next = mode === 'year'
      ? { mode, year: draft.year, month: 0, day: 1 }
      : mode === 'quarter'
        ? { mode, year: draft.year, month: draft.month, day: 1 }
        : mode === 'month'
          ? { mode, year: draft.year, month: draft.month, day: 1 }
          : { mode, year: draft.year, month: draft.month, day: draft.day }
    onChange(next)
    setOpen(false)
  }
  const stepMonth = amount => {
    const next = new Date(cursor.year, cursor.month + amount, 1)
    setCursor({ year: next.getFullYear(), month: next.getMonth() })
    setDraft(current => ({ ...current, year: next.getFullYear(), month: next.getMonth() }))
  }

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={begin}
        className="flex items-center gap-2 rounded-xl px-3 py-2 text-sm"
        style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Choose reporting period; current period is ${formatPeriodLabel(value, settings)}`}
      >
        <Icon name="calendar" size={15} color="var(--primary)" />
        <span className="text-xs font-semibold rounded-md px-1.5 py-0.5" style={{ background: 'var(--primary-light)', color: 'var(--primary)' }}>Period</span>
        <span className="font-semibold">{formatPeriodLabel(value, settings)}</span>
      </button>
      {open && (
        <div className="period-popover dropdown-anim card absolute right-0 mt-2 z-20" style={{ width: 'min(320px, calc(100vw - 32px))', padding: 14 }} role="dialog" aria-label="Choose reporting period">
          <div className="grid grid-cols-4 gap-1.5">
            {PERIOD_MODES.map(([key, label]) => (
              <button
                key={key}
                type="button"
                className="rounded-lg py-2 text-xs font-semibold"
                style={{
                  background: mode === key ? 'var(--primary)' : 'var(--bg)',
                  color: mode === key ? '#fff' : 'var(--text)',
                  border: '1px solid var(--border)',
                }}
                aria-pressed={mode === key}
                onClick={() => chooseMode(key)}
              >
                {label}
              </button>
            ))}
          </div>

          {mode && draft && (
            <div className="mt-3">
              {mode !== 'day' && (
                <label className="block text-xs font-semibold mb-2">
                  Year
                  <select className="mt-1" value={draft.year} onChange={event => chooseYear(Number(event.target.value))} aria-label="Choose year" disabled={!years.length}>
                    {years.map(year => <option key={year} value={year}>{year}</option>)}
                  </select>
                </label>
              )}

              {mode === 'quarter' && (
                <div className="grid grid-cols-2 gap-2">
                  {[0, 1, 2, 3].map(quarter => (
                    <button
                      key={quarter}
                      type="button"
                      className="rounded-lg py-3 text-sm font-semibold"
                      style={{
                        background: Math.floor(draft.month / 3) === quarter ? 'var(--primary)' : 'var(--bg)',
                        color: Math.floor(draft.month / 3) === quarter ? '#fff' : 'var(--text)',
                        border: '1px solid var(--border)',
                      }}
                      aria-pressed={Math.floor(draft.month / 3) === quarter}
                      onClick={() => setDraft(current => ({ ...current, month: quarter * 3 }))}
                    >
                      Q{quarter + 1}
                    </button>
                  ))}
                </div>
              )}

              {mode === 'month' && (
                <label className="block text-xs font-semibold">
                  Month
                  <select className="mt-1" value={draft.month} onChange={event => chooseMonth(Number(event.target.value))} aria-label="Choose month">
                    {FULL_MONTHS.map((month, index) => (
                      <option key={month} value={index} disabled={!salesMonths.has(`${draft.year}-${String(index).padStart(2, '0')}`)}>{month}</option>
                    ))}
                  </select>
                </label>
              )}

              {mode === 'day' && (
                <>
                  <div className="grid grid-cols-2 gap-2 mb-2">
                    <label className="text-xs font-semibold">
                      Year
                      <select className="mt-1" value={cursor.year} onChange={event => chooseYear(Number(event.target.value))} aria-label="Calendar year" disabled={!years.length}>
                        {years.map(year => <option key={year} value={year}>{year}</option>)}
                      </select>
                    </label>
                    <label className="text-xs font-semibold">
                      Month
                      <select className="mt-1" value={cursor.month} onChange={event => chooseMonth(Number(event.target.value))} aria-label="Calendar month">
                        {FULL_MONTHS.map((month, index) => <option key={month} value={index}>{month}</option>)}
                      </select>
                    </label>
                  </div>
                  <div className="flex items-center justify-between mb-2">
                    <button type="button" aria-label="Previous month" onClick={() => stepMonth(-1)} disabled={cursor.year === firstYear && cursor.month === 0} className="px-2 text-lg disabled:opacity-30" style={{ color: 'var(--text-muted)' }}>‹</button>
                    <span className="font-bold text-sm">{FULL_MONTHS[cursor.month]} {cursor.year}</span>
                    <button type="button" aria-label="Next month" onClick={() => stepMonth(1)} disabled={cursor.year > latest.year || (cursor.year === latest.year && cursor.month >= latest.month)} className="px-2 text-lg disabled:opacity-30" style={{ color: 'var(--text-muted)' }}>›</button>
                  </div>
                  <div className="grid grid-cols-7 gap-0.5 mb-1">
                    {WEEKDAYS.map(day => <span key={day} className="text-center text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>{day}</span>)}
                  </div>
                  <div className="grid grid-cols-7 gap-0.5">
                    {Array.from({ length: firstWeekday }, (_, index) => <span key={`blank-${index}`} />)}
                    {Array.from({ length: daysInMonth }, (_, index) => index + 1).map(day => {
                      const key = dateKey({ year: cursor.year, month: cursor.month, day })
                      const selected = draft.year === cursor.year && draft.month === cursor.month && draft.day === day
                      return (
                        <button
                          key={day}
                          type="button"
                          disabled={!salesDays.has(key) || key > latestKey}
                          onClick={() => setDraft(current => ({ ...current, year: cursor.year, month: cursor.month, day }))}
                          className="relative rounded-lg py-2 text-sm font-medium disabled:cursor-not-allowed"
                          style={{ background: selected ? 'var(--primary)' : 'transparent', color: selected ? '#fff' : !salesDays.has(key) || key > latestKey ? '#d6c3c9' : 'var(--text)' }}
                        >
                          {day}
                          {salesDays.has(key) && !selected && <span className="absolute left-1/2 -translate-x-1/2 rounded-full" style={{ bottom: 3, width: 4, height: 4, background: 'var(--primary)' }} />}
                        </button>
                      )
                    })}
                  </div>
                </>
              )}

              <div className="flex items-center justify-between mt-3">
                {value
                  ? <button type="button" className="btn-ghost" style={{ padding: '4px 8px', fontSize: 11 }} onClick={() => { onReset(); setOpen(false) }}>All time</button>
                  : <span />}
                <div className="flex items-center gap-2">
                  <button type="button" className="btn-ghost" onClick={() => setOpen(false)}>Cancel</button>
                  <button type="button" className="btn-primary" onClick={apply} disabled={!years.length}>Apply</button>
                </div>
              </div>
            </div>
          )}

          {!mode && value && (
            <div className="flex justify-end mt-3">
              <button type="button" className="btn-ghost" style={{ padding: '4px 8px', fontSize: 11 }} onClick={() => { onReset(); setOpen(false) }}>All time</button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export default function Reports({ orgs, transactions, products, inventory, customers = [], toast }) {
  const settings = useAppSettings()
  const [orgScope, setOrgScope] = useState('All')
  const [period, setPeriod] = useState(null)
  const [previewTitle, setPreviewTitle] = useState(null)
  const [periodHistory, setPeriodHistory] = useState([])
  const [page, setPage] = useState(1)
  const PER_PAGE = 30
  const [serverTransactions, setServerTransactions] = useState(null)
  const [comparisonTx, setComparisonTx] = useState([])
  const [reportLoading, setReportLoading] = useState(false)
  const requestId = useRef(0)
  const label = formatPeriodLabel(period, settings)
  const scopeName = orgScope === 'All' ? 'All Organizations' : orgScope
  const periodTransactions = useMemo(
    () => transactions.filter(transaction => orgScope === 'All' || transaction.org === orgScope),
    [transactions, orgScope]
  )

  useEffect(() => {
    if (!period) {
      setServerTransactions(null)
      setComparisonTx([])
      setReportLoading(false)
      return undefined
    }
    const request = ++requestId.current
    const range = getReportPeriodRange(period)
    const previousRange = getReportPeriodRange(getPreviousReportPeriod(period))
    const orgId = orgScope === 'All' ? null : orgs.find(org => org.name === orgScope)?.id
    setReportLoading(true)
    Promise.all([
      reportsApi.transactions({ ...range, orgId }),
      reportsApi.transactions({ ...previousRange, orgId }),
    ])
      .then(([current, previous]) => {
        if (request !== requestId.current) return
        setServerTransactions(current.transactions || [])
        setComparisonTx(previous.transactions || [])
      })
      .catch(error => {
        if (request !== requestId.current) return
        setServerTransactions([])
        setComparisonTx([])
        toast({ msg: error.message || 'Failed to load orders for this reporting period.', type: 'error' })
      })
      .finally(() => {
        if (request === requestId.current) setReportLoading(false)
      })
    return () => {
      if (request === requestId.current) requestId.current += 1
    }
  }, [period, orgScope, orgs, toast])

  const pickPeriod = (next) => {
    setPeriod(next)
    setPeriodHistory([])
    setPage(1)
  }
  const drillPeriod = (next) => {
    setPeriodHistory(history => [...history, period])
    setPeriod(next)
    setPage(1)
  }
  const goBack = () => {
    if (!periodHistory.length) return
    setPeriod(periodHistory[periodHistory.length - 1])
    setPeriodHistory(history => history.slice(0, -1))
    setPage(1)
  }

  const scopedOrgs = useMemo(
    () => (orgScope === 'All' ? orgs : orgs.filter(o => o.name === orgScope)),
    [orgs, orgScope]
  )

  const reportTransactions = serverTransactions === null ? transactions : serverTransactions
  const filteredTx = useMemo(
    () => reportTransactions.filter(t => (orgScope === 'All' || t.org === orgScope) && isTxInPeriod(t, period, settings)),
    [reportTransactions, orgScope, period, settings]
  )

  const summarize = (rows) => {
    const paidTx = rows.filter(t => t.status === 'Success')
    const grossSales = paidTx.reduce((s, t) => s + Number(t.amount || 0), 0)
    const netSalesTotal = Math.round(netSales(rows, orgs) * 100) / 100
    const totalOrders = rows.length
    const totalUnits = rows
      .filter(t => t.status !== 'Cancelled' && t.status !== 'Failed')
      .reduce((s, t) => s + Number(t.items || 0), 0)
    const avgOrder = paidTx.length ? Math.round((netSalesTotal / paidTx.length) * 100) / 100 : 0
    return {
      grossSales,
      net_sales: netSalesTotal,
      orders: totalOrders,
      units: totalUnits,
      avg_order: avgOrder,
    }
  }

  const summary = useMemo(() => summarize(filteredTx), [filteredTx, orgs])
  const previousSummary = useMemo(() => summarize(comparisonTx), [comparisonTx, orgs])
  const comparisonLabel = period ? `vs previous ${MODE_LABELS[period.mode].toLowerCase()}` : 'All time'
  const compareValue = (current, previous) => ({
    up: current >= previous,
    trend: previous === 0
      ? (current === 0 ? '0%' : 'New')
      : `${Math.round(((current - previous) / Math.abs(previous)) * 100)}%`,
  })

  const chartSeries = useMemo(
    () => buildSalesBuckets(filteredTx, period, resolveTimeZone(settings?.timezone), orgs, netSales),
    [filteredTx, period, orgs, settings]
  )

  const orgUnits = useMemo(() => scopedOrgs.map(o => ({
    name: o.name,
    value: filteredTx
      .filter(t => t.org === o.name && t.status !== 'Cancelled' && t.status !== 'Failed')
      .reduce((s, t) => s + Number(t.items || 0), 0),
    fill: ORG_HEX[o.color] || 'var(--primary)',
  })), [scopedOrgs, filteredTx])

  const totalUnits = orgUnits.reduce((s, o) => s + o.value, 0)
  const ringMax = Math.max(1, ...orgUnits.map(o => o.value)) * 1.15

  const buyers = useMemo(() => {
    const map = new Map()
    for (const tx of filteredTx) {
      if (!map.has(tx.org)) map.set(tx.org, new Set())
      const buyerKey = tx.customerId ? String(tx.customerId) : String(tx.customer || '').trim().toLowerCase()
      if (buyerKey) map.get(tx.org).add(buyerKey)
    }
    return scopedOrgs.map(o => ({
      name: o.name,
      color: ORG_HEX[o.color] || 'var(--primary)',
      count: map.get(o.name)?.size || 0,
    }))
  }, [scopedOrgs, filteredTx])

  const totalBuyers = useMemo(() => {
    const all = new Set()
    for (const tx of filteredTx) {
      const buyerKey = tx.customerId ? String(tx.customerId) : String(tx.customer || '').trim().toLowerCase()
      if (buyerKey) all.add(buyerKey)
    }
    return all.size
  }, [filteredTx])
  const maxBuyers = Math.max(1, ...buyers.map(b => b.count))

  const breadcrumbs = useMemo(() => {
    if (!period) return [{ label: 'All time', period: null }]
    const crumbs = [
      { label: String(period.year), period: { mode: 'year', year: period.year, month: 0, day: 1 } },
    ]
    if (period.mode === 'quarter' || period.mode === 'month' || period.mode === 'day') {
      const quarterMonth = Math.floor(period.month / 3) * 3
      crumbs.push({
        label: `Q${Math.floor(period.month / 3) + 1}`,
        period: { mode: 'quarter', year: period.year, month: quarterMonth, day: 1 },
      })
    }
    if (period.mode === 'month' || period.mode === 'day') {
      crumbs.push({
        label: FULL_MONTHS[period.month],
        period: { mode: 'month', year: period.year, month: period.month, day: 1 },
      })
    }
    if (period.mode === 'day') {
      crumbs.push({
        label: formatReportDate(dateKey(period), settings),
        period: { mode: 'day', year: period.year, month: period.month, day: period.day },
      })
    }
    return crumbs
  }, [period, settings])

  const selectBreadcrumb = (index) => {
    setPeriod(breadcrumbs[index].period)
    setPeriodHistory(breadcrumbs.slice(0, index).map(crumb => crumb.period))
  }

  const drillChartPeriod = (bucket) => {
    if (!period) {
      drillPeriod({ mode: 'year', year: bucket.year, month: 0, day: 1 })
    } else if (period.mode === 'year') {
      drillPeriod({ mode: 'quarter', year: bucket.year, month: Math.floor(bucket.month / 3) * 3, day: 1 })
    } else if (period.mode === 'quarter') {
      drillPeriod({ mode: 'month', year: bucket.year, month: bucket.month, day: 1 })
    } else if (period.mode === 'month') {
      drillPeriod({ mode: 'day', year: bucket.year, month: bucket.month, day: bucket.day })
    }
  }

  const maxSales = Math.max(1, ...chartSeries.map(item => item.net_sales))

  const preview = useMemo(() => {
    if (!previewTitle) return null
    const customerOrders = new Map()
    for (const tx of filteredTx) {
      const key = String(tx.customer || '').trim().toLowerCase()
      if (!key) continue
      const orders = customerOrders.get(key) || []
      orders.push(tx)
      customerOrders.set(key, orders)
    }
    const periodCustomers = customers
      .filter(customer => orgScope === 'All' || (customer.orgs || []).includes(orgScope))
      .filter(customer => customerOrders.has(String(customer.name || '').trim().toLowerCase()))
      .map(customer => {
        const orders = customerOrders.get(String(customer.name || '').trim().toLowerCase())
        const successful = orders.filter(tx => tx.status === 'Success')
        const last = orders.map(tx => dateParts(tx.date, settings)).filter(Boolean)
          .sort((a, b) => dateKey(b).localeCompare(dateKey(a)))[0]
        return {
          ...customer,
          orders: orders.length,
          total: successful.reduce((sum, tx) => sum + Number(tx.amount || 0), 0),
          last: last ? dateKey(last) : customer.last,
        }
      })
    const baseData = {
      orgs: scopedOrgs,
      transactions: filteredTx,
      products: orgScope === 'All' ? products : products.filter(p => p.org === orgScope),
      inventory: orgScope === 'All' ? inventory : inventory.filter(i => i.org === orgScope),
      customers: periodCustomers,
    }
    const built = buildReport(previewTitle, scopeName, baseData)
    return {
      title: previewTitle,
      scope: scopeName,
      period: label,
      ...built,
    }
  }, [previewTitle, scopedOrgs, filteredTx, orgScope, products, inventory, customers, scopeName, label, settings])

  const imgFor = (t) => productImage(products, t.product, t.org)
  const pageCount = Math.max(1, Math.ceil(filteredTx.length / PER_PAGE))
  const curPage = Math.min(page, pageCount)
  const displayRecentOrders = filteredTx.slice((curPage - 1) * PER_PAGE, curPage * PER_PAGE)
  const salesChange = compareValue(summary.net_sales, previousSummary.net_sales)
  const ordersChange = compareValue(summary.orders, previousSummary.orders)
  const unitsChange = compareValue(summary.units, previousSummary.units)
  const averageChange = compareValue(summary.avg_order, previousSummary.avg_order)

  return (
    <div>
      <PageHeader
        eyebrow="Business Intelligence"
        title="Reports & Analytics"
        sub={(
          <span>
            Sales, inventory, and customer overview for {scopeName} ·{' '}
            <span className="font-semibold" style={{ color: 'var(--primary)' }}>{label}</span>
          </span>
        )}
      >
        <select
          className="pill-select"
          style={{ padding: '8px 12px', fontSize: 13 }}
          value={orgScope}
          onChange={e => {
            setOrgScope(e.target.value)
            setPage(1)
            setPeriod(null)
            setPeriodHistory([])
          }}
          aria-label="Organization scope"
        >
          <option value="All">All Organizations</option>
          {orgs.map(o => <option key={o.id} value={o.name}>{o.name}</option>)}
        </select>
        <PeriodPicker value={period} transactions={periodTransactions} settings={settings} onChange={pickPeriod} onReset={() => pickPeriod(null)} />
      </PageHeader>

      <div className="grid grid-cols-4 gap-3 mb-4 stagger">
        {[
          { title: 'Sales Performance Report', type: 'sales' },
          { title: 'Inventory Health Report', type: 'inventory' },
          { title: 'Customer Analytics Report', type: 'customers' },
          { title: 'Financial Summary Report', type: 'finance' },
        ].map(report => (
          <button
            key={report.title}
            onClick={() => setPreviewTitle(report.title)}
            className="report-action-card min-w-0 text-left"
            aria-pressed={previewTitle === report.title}
            aria-controls={previewTitle ? 'report-preview' : undefined}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 8, padding: '8px 10px' }}
          >
            <span className="kpi-icon flex-shrink-0" style={{ width: 30, height: 30, borderRadius: 9 }}><ReportIcon type={report.type} /></span>
            <span className="min-w-0">
              <span className="block text-xs font-semibold">{report.title}</span>
              <span className="block" style={{ color: 'var(--text-muted)', fontSize: 11 }}>Preview &amp; download</span>
            </span>
          </button>
        ))}
      </div>

      {preview && <ReportPreview report={preview} orgs={orgs} onClose={() => setPreviewTitle(null)} toast={toast} />}

      {!preview && (
        <>
          <div className="grid grid-cols-4 gap-3 mb-4 stagger" aria-label="Sales Summary Metrics">
            <KpiCard
              icon="revenue"
              label="Net Sales"
              value={peso(summary.net_sales)}
              compact
              trend={period ? salesChange.trend : `Gross ${peso(summary.grossSales)}`}
              up={period ? salesChange.up : true}
              note={period ? comparisonLabel : 'After org tax'}
            />
            <KpiCard
              icon="orders"
              label="Orders"
              value={summary.orders.toLocaleString('en-PH')}
              compact
              trend={period ? ordersChange.trend : 'All time'}
              up={period ? ordersChange.up : true}
              note={period ? comparisonLabel : 'Total transactions'}
            />
            <KpiCard
              icon="box"
              label="Units Sold"
              value={summary.units.toLocaleString('en-PH')}
              compact
              trend={period ? unitsChange.trend : `${chartSeries.length} periods`}
              up={period ? unitsChange.up : true}
              note={period ? comparisonLabel : 'Total quantity'}
            />
            <KpiCard
              icon="trend"
              label="Avg Order Value"
              value={peso(summary.avg_order)}
              compact
              trend={period ? averageChange.trend : 'Net Sales'}
              up={period ? averageChange.up : true}
              note={period ? comparisonLabel : 'Per successful order'}
            />
          </div>

          <div className="card mb-4">
            <div className="flex items-start justify-between gap-3 mb-4">
              <div>
                <div className="card-title">Sales Overview</div>
                <div className="card-sub">{label} · Net sales by {period?.mode === 'month' ? 'day' : period?.mode === 'year' || period?.mode === 'quarter' ? 'month' : 'year'}</div>
              </div>
              <div className="flex items-center gap-2">
                {periodHistory.length > 0 && (
                  <button type="button" className="btn-ghost" onClick={goBack} aria-label="Go back to the previous reporting period">
                    ← Back
                  </button>
                )}
                <span className="text-sm font-semibold" style={{ color: 'var(--primary)' }}>{label}</span>
              </div>
            </div>
            <nav className="report-breadcrumbs mb-4" aria-label="Reporting period breadcrumb">
              {breadcrumbs.map((crumb, index) => (
                <span key={`${crumb.label}-${index}`} className="inline-flex items-center gap-2">
                  {index > 0 && <span aria-hidden="true" style={{ color: 'var(--text-muted)' }}>›</span>}
                  <button
                    type="button"
                    className="report-period-link"
                    onClick={() => selectBreadcrumb(index)}
                    aria-current={index === breadcrumbs.length - 1 ? 'page' : undefined}
                    aria-label={`Show ${crumb.label}`}
                  >
                    {crumb.label}
                  </button>
                </span>
              ))}
            </nav>
            {reportLoading ? (
              <div className="text-sm py-12 text-center" style={{ color: 'var(--text-muted)' }}>Loading reporting period…</div>
            ) : period?.mode === 'day' ? (
              <div className="text-sm py-8 text-center" style={{ color: 'var(--text-muted)' }}>
                Showing all {filteredTx.length} orders for {label} below.
              </div>
            ) : chartSeries.length ? (
              <div style={{ overflowX: 'auto' }}>
                <div
                  className="report-sales-chart"
                  style={{
                    minWidth: `${Math.max(100, chartSeries.length * 38)}px`,
                    gridTemplateColumns: `repeat(${chartSeries.length}, minmax(30px, 1fr))`,
                  }}
                >
                  {chartSeries.map(item => {
                    const targetLabel = !period
                      ? `${item.year}`
                      : period.mode === 'year'
                        ? `Q${Math.floor(item.month / 3) + 1} ${item.year}`
                        : period.mode === 'quarter'
                          ? `${FULL_MONTHS[item.month]} ${item.year}`
                          : formatReportDate(dateKey(item), settings)
                    return (
                      <button
                        key={item.key}
                        type="button"
                        className="report-drill-bar"
                        onClick={() => drillChartPeriod(item)}
                        aria-label={`Drill into ${targetLabel}: ${item.orders} orders, ${peso(item.net_sales)} net sales`}
                        title={`${targetLabel}: ${item.orders} orders · ${peso(item.net_sales)}`}
                      >
                        <span className="report-drill-bar-value">{item.net_sales ? peso(item.net_sales) : '—'}</span>
                        <span className="report-drill-bar-track">
                          <span className="report-drill-bar-fill" style={{ height: `${Math.max(3, (item.net_sales / maxSales) * 100)}%` }} />
                        </span>
                        <span className="report-drill-bar-label">{item.label}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            ) : (
              <div className="text-sm py-12 text-center" style={{ color: 'var(--text-muted)' }}>No sales for this period.</div>
            )}
          </div>

          <div className="card mb-4" style={{ overflow: 'visible' }}>
            <CardHead title="Recent Orders" sub={`${filteredTx.length} matching records`} />
            <div style={{ overflowX: 'auto' }}>
              <table className="table-soft" style={{ width: '100%', minWidth: 980 }}>
                <thead>
                  <tr><th>Order No.</th><th>Product</th><th>Organization</th><th>Date</th><th>Price</th><th>Status</th></tr>
                </thead>
                <tbody>
                  {displayRecentOrders.map((t, idx) => (
                    <tr key={t.uuid || t.id || idx}>
                      <td className="font-mono text-xs" style={{ color: 'var(--primary)', fontWeight: 600 }}>#{t.id}</td>
                      <td>
                        <div className="flex items-center gap-2.5">
                          <ProductThumb src={imgFor(t)} name={t.product || ''} size={36} />
                          <div>
                            <div className="text-sm font-medium">{t.product}</div>
                            <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                              {t.items} unit{t.items > 1 ? 's' : ''} · {t.customer}{t.division ? ` · ${t.division}` : ''}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td><OrgBadge name={t.org} /></td>
                      <td className="text-xs whitespace-nowrap">
                        <button
                          type="button"
                          className="report-date-link"
                          onClick={() => {
                            const parts = dateParts(t.date, settings)
                            if (parts) drillPeriod({ mode: 'day', ...parts })
                          }}
                          aria-label={`Drill into orders from ${formatReportDate(t.date, settings)}`}
                          title={`Show orders from ${formatReportDate(t.date, settings)}`}
                        >
                          {formatReportDate(t.date, settings)}
                        </button>
                      </td>
                      <td className="font-semibold">{peso(t.amount)}</td>
                      <td><StatusBadge s={t.status} /></td>
                    </tr>
                  ))}
                  {displayRecentOrders.length === 0 && (
                    <tr><td colSpan={6} style={{ textAlign: 'center', padding: 24, color: 'var(--text-muted)' }}>No orders match {label}.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <Pagination page={curPage} total={filteredTx.length} perPage={PER_PAGE} onChange={setPage} />
          </div>

          <div className="grid grid-cols-3 gap-4 mb-4 items-stretch">
            <div className="card col-span-2 flex flex-col">
              <CardHead title="Product Statistic" sub={`Units ordered · ${label}`} />
              <div className="grid grid-cols-2 gap-4 flex-1 items-center">
                <div className="flex items-center justify-center gap-3 min-w-0">
                  <div style={{ width: 150, height: 150, flexShrink: 0 }}>
                    <ResponsiveContainer width="100%" height="100%">
                      <RadialBarChart data={orgUnits} innerRadius="38%" outerRadius="100%" startAngle={90} endAngle={-270} barSize={11}>
                        <PolarAngleAxis type="number" domain={[0, ringMax]} tick={false} />
                        <RadialBar dataKey="value" background={{ fill: 'var(--track)' }} cornerRadius={8} animationDuration={800} />
                      </RadialBarChart>
                    </ResponsiveContainer>
                  </div>
                  <div>
                    <div className="font-extrabold" style={{ fontSize: 28, letterSpacing: '-0.02em' }}>{totalUnits.toLocaleString()}</div>
                    <div className="text-xs" style={{ color: 'var(--text-muted)' }}>Total units</div>
                  </div>
                </div>
                <div className="min-w-0">
                  {orgUnits.map(o => (
                    <div key={o.name} className="flex items-center gap-2 py-1.5 text-xs">
                      <span style={{ width: 10, height: 10, borderRadius: 3, background: o.fill, flexShrink: 0 }} />
                      <span className="flex-1 font-medium min-w-0">{o.name}</span>
                      <span className="font-semibold">{o.value}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="card flex flex-col">
              <CardHead title="Customer Growth" sub={`Unique buyers · ${label}`} />
              <div className="relative mx-auto flex-shrink-0" style={{ width: 240, height: 190, maxWidth: '100%' }}>
                <div className="absolute flex flex-col items-center justify-center rounded-full text-white font-bold" style={{ width: 104, height: 104, left: 68, top: 4, background: 'var(--primary-dark)' }}>
                  <span style={{ fontSize: 22 }}>{totalBuyers}</span><span style={{ fontSize: 10, opacity: 0.85 }}>total</span>
                </div>
                {buyers.map((b, i) => {
                  const size = 44 + (b.count / maxBuyers) * 22
                  const spots = [{ left: 20, top: 10 }, { left: 34, top: 74 }, { left: 140, top: 90 }, { left: 150, top: 18 }, { left: 6, top: 104 }]
                  const pos = spots[i % spots.length]
                  return (
                    <div
                      key={b.name}
                      className="absolute flex items-center justify-center rounded-full text-white text-sm font-bold"
                      title={b.name}
                      style={{ ...pos, width: size, height: size, background: b.color, border: '3px solid var(--surface)', boxShadow: '0 6px 14px rgba(51,44,46,0.12)' }}
                    >
                      {b.count}
                    </div>
                  )
                })}
              </div>
              <div className="mt-3">
                {buyers.map(b => (
                  <div key={b.name} className="mb-2.5">
                    <div className="flex justify-between text-xs mb-1"><span className="font-medium">{b.name}</span><span style={{ color: 'var(--text-muted)' }}>{b.count} buyers</span></div>
                    <div style={{ height: 6, borderRadius: 99, background: 'var(--track)', overflow: 'hidden' }}>
                      <div className="bar-fill" style={{ width: `${(b.count / maxBuyers) * 100}%`, height: '100%', borderRadius: 99, background: b.color }} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
