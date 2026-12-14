import { peso, netSales, taxRateFor } from './utils.jsx'
import { formatDate, formatDateTime, getBusinessForScope, getSettings, useAppSettings } from './settings.js'
import logo from './assets/minilikha-logo.png'

// Builds the rows for a report from live data. `scope` is an org name or 'All Organizations'.
export function buildReport(title, scope, { orgs, transactions, products, inventory, customers = [] }, dateFilter = null) {
  const settings = getSettings()
  const inScope = (org) => scope === 'All Organizations' || org === scope
  const tx = transactions.filter(t => inScope(t.org) && (!dateFilter || dateFilter(t.date)))
  const prods = products.filter(p => inScope(p.org))
  const inv = inventory.filter(i => inScope(i.org))
  const custs = scope === 'All Organizations'
    ? customers
    : customers.filter(c => (c.orgs || []).includes(scope))
  const t = title.toLowerCase()

  if (t.includes('inventory')) return {
    summary: [['Items Tracked', inv.length], ['Need Reorder', inv.filter(i => i.status !== 'Sufficient' && i.status !== 'In Stock').length], ['Out of Stock', inv.filter(i => i.status === 'Out of Stock').length], ['Units on Hand', inv.reduce((s, i) => s + i.stock, 0)]],
    columns: ['Product ID', 'Item', 'Organization', 'Category', 'Stock', 'Reorder Point', 'Status'],
    rows: inv.map(i => [i.sku, i.name, i.org, i.category, i.stock, i.reorder, i.status]),
  }
  if (t.includes('customer')) return {
    summary: [['Customers', custs.length], ['Total Orders', custs.reduce((s, c) => s + (c.orders || 0), 0)], ['Lifetime Value', peso(custs.reduce((s, c) => s + (c.total || 0), 0))], ['Multi-Org Buyers', custs.filter(c => (c.orgs || []).length > 1).length]],
    columns: ['Customer', 'Email', 'Organizations', 'Orders', 'Total Spent', 'Last Order'],
    rows: custs.map(c => [c.name, c.email, (c.orgs || []).join(', '), c.orders, peso(c.total), formatDate(c.last, settings)]),
  }
  if (t.includes('product')) return {
    summary: [['Products', prods.length], ['In Stock', prods.filter(p => p.status === 'In Stock').length], ['Avg. Margin', prods.length ? `${Math.round(prods.reduce((s, p) => s + (p.retail > 0 ? (p.retail - p.cost) / p.retail : 0), 0) / prods.length * 100)}%` : '—'], ['Stock Value', peso(prods.reduce((s, p) => s + p.cost * p.stock, 0))]],
    columns: ['Product ID', 'Product', 'Organization', 'Category', 'Retail', 'Cost', 'Margin', 'Stock', 'Status'],
    rows: prods.map(p => [p.sku, p.name, p.org, p.category, peso(p.retail), peso(p.cost), `${Math.round((p.retail > 0 ? (p.retail - p.cost) / p.retail : 0) * 100)}%`, p.stock, p.status]),
  }
  const grossSales = (list) => list.reduce((s, x) => s + (x.status === 'Success' ? Number(x.amount || 0) : 0), 0)
  const vatableAmount = (x) => Number(x.amount || 0) / (1 + taxRateFor(orgs, x.org) / 100)

  if (t.includes('financial')) {
    const rows = orgs.filter(o => inScope(o.name)).map(o => {
      const orgTx = tx.filter(x => x.org === o.name)
      return [o.name, orgTx.filter(x => x.status === 'Success').length, peso(grossSales(orgTx)), peso(netSales(orgTx, orgs))]
    })
    return {
      summary: [
        ['Total Sales', peso(grossSales(tx))],
        ['Vatable Sales (Excl. VAT)', peso(netSales(tx, orgs))],
        ['Pending', peso(tx.filter(x => x.status === 'Pending').reduce((s, x) => s + x.amount, 0))],
        ['Cancelled', peso(tx.filter(x => x.status === 'Cancelled').reduce((s, x) => s + x.amount, 0))],
        ['Organizations', rows.length],
      ],
      columns: ['Organization', 'Successful Orders', 'Total Sales', 'Vatable Sales (Excl. VAT)'], rows,
    }
  }
  return {
    summary: [
      ['Total Sales', peso(grossSales(tx))],
      ['Vatable Sales (Excl. VAT)', peso(netSales(tx, orgs))],
      ['Transactions', tx.length],
      ['Successful', tx.filter(x => x.status === 'Success').length],
      ['Avg. Order', peso(tx.length ? tx.reduce((s, x) => s + x.amount, 0) / tx.length : 0)],
    ],
    columns: ['Transaction', 'Date', 'Customer', 'Organization', 'Items', 'Amount', 'Vatable Sales', 'Status'],
    rows: tx.map(x => [x.id, formatDate(x.date, settings), x.customer, x.org, x.items, peso(x.amount), peso(vatableAmount(x)), x.status]),
  }
}

export function downloadCSV(filename, columns, rows) {
  const esc = v => `"${String(v ?? '').replace(/"/g, '""')}"`
  const csv = [columns, ...rows].map(r => r.map(esc).join(',')).join('\n')
  const url = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a'); a.href = url; a.download = filename; a.click()
  URL.revokeObjectURL(url)
}

const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')
const escHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export default function ReportPreview({ report, orgs = [], onClose, toast }) {
  const settings = useAppSettings()
  const { title, scope, period, summary, columns, rows } = report
  const scopedOrg = orgs.find(o => o.name === scope) || null
  const biz = getBusinessForScope(settings, scope, scopedOrg)
  const contactLine = [biz.email, biz.phone, biz.address].filter(Boolean).join(' · ')
  const generated = formatDateTime(new Date(), settings)
  const file = `${slug(title)}-${slug(scope)}`

  const download = () => { downloadCSV(`${file}.csv`, columns, rows); toast({ msg: `${title} downloaded.`, type: 'success' }) }
  const printPdf = () => {
    const html = document.getElementById('report-doc').outerHTML
    const w = window.open('', '_blank')
    if (!w) { toast({ msg: 'Allow pop-ups to save as PDF.', type: 'error' }); return }
    w.document.write(`<html><head><base href="${escHtml(window.location.origin)}/"><title>${escHtml(file)}</title><style>
      body{font-family:Inter,Arial,sans-serif;color:#3D1A24;padding:32px} table{width:100%;border-collapse:collapse;font-size:12px}
      th{text-align:left;color:#A87080;border-bottom:1px solid #FFC9D7;padding:8px} td{border-bottom:1px solid #FFE3EA;padding:8px}
      .sum{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin:16px 0} .sum div{border:1px solid #FFC9D7;border-radius:10px;padding:10px}
      img{height:44px}</style></head><body>${html}</body></html>`)
    w.document.close(); w.focus(); setTimeout(() => w.print(), 300)
  }

  return (
    <div className="report-inline-preview mb-4" id="report-preview" role="region" aria-label={`${title} report preview`}>
      <div className="card mb-4">
        <div className="flex flex-wrap justify-between items-center gap-3">
          <div>
            <div className="font-bold">Report Preview</div>
            <div className="text-xs" style={{ color: 'var(--text-muted)' }}>{rows.length} rows · {title}</div>
          </div>
          <div className="flex flex-wrap gap-2 items-center">
            <button className="btn-ghost" style={{ padding: '6px 14px', fontSize: 13 }} onClick={onClose}>Close Preview</button>
            <button className="btn-ghost" style={{ padding: '6px 14px', fontSize: 13 }} onClick={printPdf}>Print / Save PDF</button>
            <button className="btn-primary" style={{ padding: '6px 14px', fontSize: 13 }} onClick={download}>↓ Download CSV</button>
          </div>
        </div>
      </div>
      <div className="report-preview-body" style={{ overflow: 'auto' }}>
        <div id="report-doc" style={{ background: '#fff', border: '1px solid var(--border)', borderRadius: 12, padding: 28, width: '100%', maxWidth: '100%', overflow: 'hidden' }}>
          <div className="flex flex-wrap justify-between items-start gap-3" style={{ display: 'flex', justifyContent: 'space-between' }}>
            <div>
              <h2 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>{title}</h2>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>{scope}{period ? ` · ${period}` : ''} · Generated {generated}</div>
              {biz.company && <div style={{ fontSize: 12, fontWeight: 600, marginTop: 6 }}>{biz.company}{biz.tin ? ` · TIN: ${biz.tin}` : ''}</div>}
              {contactLine && <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>{contactLine}</div>}
            </div>
            <img src={logo} alt="MiniLikha" style={{ height: 44, objectFit: 'contain' }} />
          </div>
          <div className="sum grid gap-3" style={{ margin: '18px 0', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
            {summary.map(([k, v]) => (
              <div key={k} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: '10px 12px' }}>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{k}</div>
                <div style={{ fontSize: 16, fontWeight: 700 }}>{v}</div>
              </div>
            ))}
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', minWidth: 0 }}>
              <thead><tr>{columns.map(c => <th key={c}>{c.toUpperCase()}</th>)}</tr></thead>
              <tbody>
                {rows.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j} className="text-xs">{v}</td>)}</tr>)}
                {rows.length === 0 && <tr><td colSpan={columns.length} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>No records for this scope.</td></tr>}
              </tbody>
            </table>
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 16 }}>{biz.company || 'MiniLikha Admin Management System'} · Confidential</div>
        </div>
      </div>
    </div>
  )
}
