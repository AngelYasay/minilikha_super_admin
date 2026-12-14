import { useState } from 'react'
import { peso, grossSales } from '../utils.jsx'

export const ORG_HEX = { bead: '#e63976', crochet: '#22c55e', clay: '#3b82f6' }

export default function OrgSection({ org, index = 0, orgs = [org], products, transactions, inventory, totalSales, openOrg, setPage, openProducts }) {
  const color = ORG_HEX[org.color] || '#e63976'
  const orgTx = transactions.filter(t => t.org === org.name)
  const orgProducts = products.filter(p => p.org === org.name)
  const orgInv = inventory.filter(i => i.org === org.name)
  const alerts = orgInv.filter(i => i.status !== 'Sufficient' && i.status !== 'In Stock')
  const sales = grossSales(orgTx)
  const share = totalSales ? Math.round((sales / totalSales) * 100) : 0
  const thumbs = orgProducts.filter(p => p.image).slice(0, 3)
  const [brokenThumbs, setBrokenThumbs] = useState({})
  const displayOrgId = `ORG-${String(index + 1).padStart(3, '0')}`

  return (
    <section className="org-section card" style={{ padding: 0, overflow: 'hidden' }}>
      <div className="org-hero" style={{ borderRadius: 0, minHeight: 150 }}>
        {org.cover && <img src={org.cover} alt={`${org.name} workspace`} />}
        <div className="org-hero-body flex flex-wrap justify-between items-end gap-3" style={{ padding: '22px 24px', minHeight: 150 }}>
          <div>
            <div className="flex items-center gap-2 mb-1" style={{ fontSize: 11, letterSpacing: '0.12em', textTransform: 'uppercase', opacity: 0.85 }}>
              <span style={{ width: 8, height: 8, borderRadius: '50%', background: color, boxShadow: '0 0 0 3px rgba(255,255,255,0.35)' }} />
              {displayOrgId} · {org.code} · {org.status}
            </div>
            <h2 className="font-bold" style={{ fontSize: 24, lineHeight: 1.1 }}>{org.name}</h2>
            <p style={{ fontSize: 13, opacity: 0.85, maxWidth: 380, marginTop: 4 }}>{org.desc}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="btn-primary" style={{ padding: '7px 14px', fontSize: 13 }} onClick={() => openOrg(org.name)}>Open Dashboard →</button>
            <button onClick={() => document.getElementById('org-manage')?.scrollIntoView({ behavior: 'smooth' })} style={{ padding: '7px 14px', fontSize: 13, borderRadius: 8, background: 'rgba(255,255,255,0.18)', color: '#fff', border: '1px solid rgba(255,255,255,0.4)', backdropFilter: 'blur(6px)', cursor: 'pointer' }}>Manage</button>
          </div>
        </div>
      </div>
      <div className="grid grid-cols-5 gap-0 org-stat-strip" style={{ borderTop: '1px solid var(--border)' }}>
        {[
          { label: 'Sales', value: peso(sales), sub: `${share}% of total` },
          { label: 'Orders', value: orgTx.length, sub: `${orgTx.filter(t => t.status === 'Success').length} successful` },
          { label: 'Products', value: orgProducts.length, sub: `${orgProducts.filter(p => p.status === 'In Stock').length} in stock` },
          { label: 'Stock Alerts', value: alerts.length, sub: alerts.length ? 'needs reorder' : 'all healthy', warn: alerts.length > 0 },
        ].map((s, i) => (
          <div key={s.label} className="org-stat-cell" style={{ padding: '14px 20px' }}>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>{s.label}</div>
            <div className="font-bold" style={{ fontSize: 18, color: s.warn ? '#dc2626' : 'var(--text)' }}>{s.value}</div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{s.sub}</div>
            {i === 0 && <div style={{ height: 4, background: '#f6e1e7', borderRadius: 4, marginTop: 6 }}><div className="bar-fill" style={{ height: '100%', width: `${share}%`, background: color, borderRadius: 4 }} /></div>}
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-2" style={{ padding: '14px 20px' }}>
          {thumbs.map((p, i) => (
            brokenThumbs[p.id] ? (
              <span key={p.id} title={p.name} className="flex items-center justify-center text-xs font-bold"
                style={{ width: 40, height: 40, borderRadius: 10, border: '2px solid #fff', boxShadow: '0 2px 6px rgba(61,26,36,0.15)', marginLeft: i ? -14 : 0, background: 'var(--primary-light)', color: 'var(--primary)' }}>
                {p.name.charAt(0).toUpperCase()}
              </span>
            ) : (
              <img key={p.id} src={p.image} alt={p.name} title={p.name} onError={() => setBrokenThumbs(prev => ({ ...prev, [p.id]: true }))}
                style={{ width: 40, height: 40, borderRadius: 10, objectFit: 'cover', border: '2px solid #fff', boxShadow: '0 2px 6px rgba(61,26,36,0.15)', marginLeft: i ? -14 : 0, background: 'var(--primary-light)' }} />
            )
          ))}
          <button className="whitespace-nowrap" onClick={() => openProducts ? openProducts(org.name) : setPage('products')} style={{ fontSize: 12, color: 'var(--primary)', fontWeight: 600, marginLeft: 4 }}>Products →</button>
        </div>
      </div>
    </section>
  )
}
