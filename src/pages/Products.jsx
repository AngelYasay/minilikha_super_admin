import { useEffect, useRef, useState } from 'react'
import { PRODUCT_CATEGORIES } from '../constants.js'
import { OrgBadge, StatusBadge, Portal, ConfirmModal, Pagination, ProductThumb, peso, useFocusFlash } from '../utils.jsx'
import { formatDate, useAppSettings } from '../settings.js'
import { productsApi, uploadsApi } from '../api/resources.js'

export default function Products({ products, setProducts, orgs, categories = {}, transactions = [], onSaveProduct, onDeleteProduct, toast, initialOrg = 'All', focus, clearFocus }) {
  const settings = useAppSettings()
  const [showModal, setShowModal] = useState(false)
  const [editItem, setEditItem] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const [viewItem, setViewItem] = useState(null)
  const [orgDetails, setOrgDetails] = useState(null)
  const [loadingDetails, setLoadingDetails] = useState(false)
  const activeDetailRef = useRef(null)
  const [filterOrg, setFilterOrg] = useState(initialOrg)
  const [filterStatus, setFilterStatus] = useState('All')
  const [filterCat, setFilterCat] = useState('All')
  const [sortBy, setSortBy] = useState('name-asc')
  const [customCat, setCustomCat] = useState(false)
  // An org's categories = its preset list + saved DB categories + custom ones already used by its products
  const categoriesFor = (org) => [...new Set([...(PRODUCT_CATEGORIES[org] || []), ...(categories[org] || []), ...products.filter(p => p.org === org).map(p => p.category).filter(Boolean)])]
  const visibleCats = filterOrg === 'All' ? [...new Set(orgs.flatMap(o => categoriesFor(o.name)))] : categoriesFor(filterOrg)
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const PER_PAGE = 30

  const thresholdFor = (orgName) => {
    const val = parseInt(orgs.find(o => o.name === orgName)?.threshold, 10)
    return isNaN(val) ? 10 : val
  }

  const defaultOrg = initialOrg !== 'All' ? initialOrg : (orgs[0]?.name || '')
  const [form, setForm] = useState({ name: '', org: defaultOrg, category: '', desc: '', retail: '', cost: '', stock: '', minStock: String(thresholdFor(defaultOrg)), image: '' })

  const stockStatus = (n, min = 10) => n <= 0 ? 'Out of Stock' : n <= min ? 'Low Stock' : 'In Stock'

  const sortProducts = (list) => [...list].sort((a, b) => {
    if (sortBy === 'name-asc') return a.name.localeCompare(b.name)
    if (sortBy === 'name-desc') return b.name.localeCompare(a.name)
    if (sortBy === 'price-asc') return Number(a.retail) - Number(b.retail)
    if (sortBy === 'price-desc') return Number(b.retail) - Number(a.retail)
    if (sortBy === 'stock-asc') return Number(a.stock) - Number(b.stock)
    if (sortBy === 'stock-desc') return Number(b.stock) - Number(a.stock)
    return 0
  })

  useEffect(() => {
    if (focus?.type !== 'products' || !focus.id) return
    setFilterOrg('All')
    setFilterStatus('All')
    setFilterCat('All')
    setSearch('')
    const sorted = sortProducts(products)
    const idx = sorted.findIndex(p => String(p.id) === String(focus.id))
    if (idx >= 0) setPage(Math.floor(idx / PER_PAGE) + 1)
  }, [focus, products, sortBy])

  useFocusFlash(focus, 'products', clearFocus)

  const filtered = sortProducts(
    products.filter(p =>
      (filterOrg === 'All' || p.org === filterOrg) &&
      (filterStatus === 'All' || p.status === filterStatus) &&
      (filterCat === 'All' || p.category === filterCat) &&
      (p.name + ' ' + (p.sku || '')).toLowerCase().includes(search.toLowerCase())
    )
  )

  const pageCount = Math.max(1, Math.ceil(filtered.length / PER_PAGE))
  const curPage = Math.min(page, pageCount)
  const paged = filtered.slice((curPage - 1) * PER_PAGE, curPage * PER_PAGE)

  const openAdd = () => {
    const orgName = filterOrg !== 'All' ? filterOrg : (orgs[0]?.name || '')
    const cats = categoriesFor(orgName)
    setCustomCat(false)
    setForm({ name: '', org: orgName, category: cats[0] || '', desc: '', retail: '', cost: '', stock: '0', minStock: String(thresholdFor(orgName)), image: '' })
    setEditItem(null)
    setShowModal(true)
  }

  const openEdit = (p) => {
    setCustomCat(false)
    setForm({ name: p.name, org: p.org, category: p.category, desc: p.desc || '', retail: p.retail, cost: p.cost, stock: p.stock, minStock: p.minStock ?? thresholdFor(p.org), image: p.image || '' })
    setEditItem(p)
    setShowModal(true)
  }

  const openDetail = async (p) => {
    setViewItem(p)
    setOrgDetails(null)
    setLoadingDetails(true)
    activeDetailRef.current = p.id
    try {
      const res = await productsApi.getDetails(p.id)
      if (activeDetailRef.current === p.id) {
        if (res?.product) setViewItem(res.product)
        setOrgDetails(res?.orgDetails || null)
      }
    } catch {
      if (activeDetailRef.current === p.id) setOrgDetails(null)
    } finally {
      if (activeDetailRef.current === p.id) setLoadingDetails(false)
    }
  }

  const closeDetail = () => {
    activeDetailRef.current = null
    setViewItem(null)
    setOrgDetails(null)
    setLoadingDetails(false)
  }

  const productTx = viewItem
    ? transactions.filter(t => {
        const nameLower = (viewItem.name || '').trim().toLowerCase()
        const lineMatch = Array.isArray(t.lineItems) && t.lineItems.some(li =>
          (li.productId && String(li.productId) === String(viewItem.id)) ||
          (li.name || '').trim().toLowerCase() === nameLower
        )
        if (lineMatch) return true
        return t.org === viewItem.org && nameLower && (t.product || '').toLowerCase().includes(nameLower)
      })
    : []

  const formatFieldVal = (f) => {
    if (f.format === 'peso') return peso(f.value)
    if (f.format === 'date') return formatDate(f.value, settings)
    return f.value || '—'
  }

  const handleImage = async (file) => {
    if (!file) return
    if (!file.type.startsWith('image/')) { toast({ msg: 'Please choose an image file.', type: 'error' }); return }
    if (file.size > 5 * 1024 * 1024) { toast({ msg: 'Image must be 5 MB or smaller.', type: 'error' }); return }
    try {
      const { url } = await uploadsApi.uploadImage(file, 'products')
      setForm(f => ({ ...f, image: url }))
      toast({ msg: 'Product image uploaded.', type: 'success' })
    } catch (err) {
      toast({ msg: err.message || 'Image upload failed.', type: 'error' })
    }
  }

  const nextSku = (orgName) => {
    const prefix = (orgs.find(o => o.name === orgName)?.code || 'PRD').split('-')[0].toUpperCase()
    const maxNum = products.reduce((m, p) => {
      const n = parseInt((p.sku || '').split('-').pop(), 10)
      return isNaN(n) ? m : Math.max(m, n)
    }, 0)
    return `${prefix}-${String(maxNum + 1).padStart(3, '0')}`
  }

  const handleSave = async () => {
    if (!form.name.trim()) { toast({ msg: 'Product name is required.', type: 'error' }); return }
    if (!form.org) { toast({ msg: 'Please select an organization.', type: 'error' }); return }
    const minStock = form.minStock === '' ? thresholdFor(form.org) : +form.minStock
    const stock = +form.stock || 0
    const s = stockStatus(stock, minStock)
    const clean = {
      ...form,
      name: form.name.trim(),
      category: form.category.trim() || 'General',
      retail: +form.retail || 0,
      cost: +form.cost || 0,
      stock,
      minStock,
      status: s,
    }
    if (onSaveProduct) {
      const ok = await onSaveProduct(clean, editItem)
      if (ok) setShowModal(false)
      return
    }
    if (editItem) {
      setProducts(products.map(p => p.id === editItem.id ? { ...p, ...clean } : p))
      toast({ msg: 'Product updated.', type: 'success' })
    } else {
      const newProduct = { id: Date.now(), sku: nextSku(form.org), ...clean }
      setProducts([...products, newProduct])
      toast({ msg: 'Product added successfully.', type: 'success' })
    }
    setShowModal(false)
  }

  const handleDelete = async (id) => {
    if (onDeleteProduct) {
      await onDeleteProduct(id)
      setConfirm(null)
      return
    }
    setProducts(products.filter(p => p.id !== id)); setConfirm(null)
    toast({ msg: 'Product deleted.', type: 'success' })
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-5">
        <div>
          <h1 className="page-title">Product Management</h1>
        </div>
      </div>

      <div className="flex gap-2 mb-4 flex-wrap">
        <select style={{ width: 'auto', padding: '6px 12px', fontSize: 13 }} value={filterOrg} onChange={e => { setFilterOrg(e.target.value); setFilterCat('All'); setPage(1) }}>
          <option value="All">Organization: All</option>
          {orgs.map(o => <option key={o.id}>{o.name}</option>)}
        </select>
        <select style={{ width: 'auto', padding: '6px 12px', fontSize: 13 }} value={filterStatus} onChange={e => { setFilterStatus(e.target.value); setPage(1) }}>
          <option value="All">Stock Status: All</option>
          <option>In Stock</option><option>Low Stock</option><option>Out of Stock</option>
        </select>
        <select style={{ width: 'auto', padding: '6px 12px', fontSize: 13 }} value={sortBy} onChange={e => { setSortBy(e.target.value); setPage(1) }} aria-label="Sort products">
          <option value="name-asc">Sort: Name (A–Z)</option>
          <option value="name-desc">Sort: Name (Z–A)</option>
          <option value="price-asc">Sort: Price (Low–High)</option>
          <option value="price-desc">Sort: Price (High–Low)</option>
          <option value="stock-asc">Sort: Stock (Low–High)</option>
          <option value="stock-desc">Sort: Stock (High–Low)</option>
        </select>
        <div className="flex-1" />
        <input style={{ width: 'min(220px, 100%)' }} placeholder="Search name or product ID..." value={search} onChange={e => { setSearch(e.target.value); setPage(1) }} />
      </div>

      <div className="flex gap-1.5 mb-4 flex-wrap items-center">
        <span className="text-xs font-semibold uppercase tracking-wide mr-1" style={{ color: 'var(--text-muted)' }}>
          {filterOrg === 'All' ? 'All categories' : `${filterOrg} categories`}
        </span>
        {['All', ...visibleCats].map(c => {
          const n = products.filter(p => (filterOrg === 'All' || p.org === filterOrg) && (c === 'All' || p.category === c)).length
          const active = filterCat === c
          return (
            <button key={c} onClick={() => { setFilterCat(c); setPage(1) }}
              style={{ padding: '4px 12px', borderRadius: 20, fontSize: 12, fontWeight: 500, border: `1px solid ${active ? 'var(--primary)' : 'var(--border)'}`,
                background: active ? 'var(--primary)' : 'var(--surface)', color: active ? '#fff' : 'var(--text-muted)', transition: 'all 0.15s' }}>
              {c} <span style={{ opacity: 0.75 }}>{n}</span>
            </button>
          )
        })}
      </div>

      <div className="card">
        <table>
          <thead><tr><th>PRODUCT ID</th><th>PRODUCT NAME</th><th>ORGANIZATION</th><th>CATEGORY</th><th>PRICE</th><th>STOCK</th><th>MIN STOCK</th><th>STATUS</th></tr></thead>
          <tbody>
            {paged.map(p => (
              <tr key={p.id} data-focus-id={`products:${p.id}`} onClick={() => openDetail(p)} style={{ cursor: 'pointer' }} title="Click to view product details">
                <td className="font-mono text-xs whitespace-nowrap" style={{ color: 'var(--primary)', fontWeight: 600 }}>{p.sku || '—'}</td>
                <td>
                  <div className="flex items-center gap-3">
                    <ProductThumb src={p.image} name={p.name} size={44} />
                    <div>
                      <div className="font-medium text-sm">{p.name}</div>
                    </div>
                  </div>
                </td>
                <td><OrgBadge name={p.org} /></td>
                <td className="text-sm">{p.category}</td>
                <td className="text-sm">₱{Number(p.retail).toFixed(2)}</td>
                <td className="text-sm font-medium">{p.stock} units</td>
                <td className="text-sm">{p.minStock ?? 10}</td>
                <td><StatusBadge s={p.status} /></td>
              </tr>
            ))}
            {filtered.length === 0 && <tr><td colSpan={8} style={{ textAlign: 'center', padding: 24, color: 'var(--text-muted)' }}>No products found.</td></tr>}
          </tbody>
        </table>
        <Pagination page={curPage} total={filtered.length} perPage={PER_PAGE} onChange={setPage} />
      </div>

      {confirm && <ConfirmModal msg={`Delete "${confirm.name}"?`} onConfirm={() => handleDelete(confirm.id)} onCancel={() => setConfirm(null)} />}

      {viewItem && <Portal>
        <div className="modal-overlay" onClick={closeDetail}>
          <div className="card" style={{ width: 'min(560px, 94vw)', maxHeight: '88vh', overflowY: 'auto' }} onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-start gap-3 mb-4">
              <div className="flex items-center gap-3 min-w-0">
                <ProductThumb src={viewItem.image} name={viewItem.name} size={56} />
                <div className="min-w-0">
                  <h2 className="font-bold text-lg" style={{ overflowWrap: 'anywhere' }}>{viewItem.name}</h2>
                  <div className="flex flex-wrap items-center gap-2 mt-1">
                    <span className="font-mono text-xs" style={{ color: 'var(--primary)', fontWeight: 600 }}>{viewItem.sku || '—'}</span>
                    <OrgBadge name={viewItem.org} />
                    <StatusBadge s={viewItem.status} />
                  </div>
                </div>
              </div>
              <button onClick={closeDetail} style={{ fontSize: 20, color: 'var(--text-muted)', background: 'none', border: 'none', cursor: 'pointer', flexShrink: 0 }}>✕</button>
            </div>

            <div className="grid grid-cols-2 gap-3 mb-4 p-3 rounded-xl" style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}>
              <div><div className="text-xs" style={{ color: 'var(--text-muted)' }}>Category</div><div className="text-sm font-medium">{viewItem.category || 'General'}</div></div>
              <div><div className="text-xs" style={{ color: 'var(--text-muted)' }}>Retail Price</div><div className="text-sm font-semibold">{peso(viewItem.retail)}</div></div>
              <div><div className="text-xs" style={{ color: 'var(--text-muted)' }}>Cost</div><div className="text-sm font-medium">{peso(viewItem.cost)}</div></div>
              <div><div className="text-xs" style={{ color: 'var(--text-muted)' }}>Current Stock</div><div className="text-sm font-semibold">{viewItem.stock} units</div></div>
              <div><div className="text-xs" style={{ color: 'var(--text-muted)' }}>Min Stock</div><div className="text-sm font-medium">{viewItem.minStock ?? 10} units</div></div>
              <div><div className="text-xs" style={{ color: 'var(--text-muted)' }}>Last Updated</div><div className="text-sm font-medium">{viewItem.updatedAt ? formatDate(viewItem.updatedAt, settings) : '—'}</div></div>
            </div>

            <div className="mb-4">
              <div className="text-xs font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>Description</div>
              <p className="text-sm" style={{ color: (orgDetails?.description || viewItem.desc) ? 'var(--text)' : 'var(--text-muted)', overflowWrap: 'anywhere' }}>
                {orgDetails?.description || viewItem.desc || 'No description provided.'}
              </p>
            </div>

            <div className="mb-4">
              <div className="text-xs font-semibold mb-2" style={{ color: 'var(--text-muted)' }}>
                {orgDetails ? `${orgDetails.sourceName} Input Details` : `${viewItem.org} Input Details`}
              </div>
              {loadingDetails ? (
                <p className="text-xs py-2" style={{ color: 'var(--text-muted)' }}>Loading organization details...</p>
              ) : orgDetails ? (
                <div className="flex flex-col gap-3">
                  {orgDetails.fields?.length > 0 && (
                    <div className="grid grid-cols-2 gap-3 p-3 rounded-xl" style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}>
                      {orgDetails.fields.map(f => (
                        <div key={f.label}>
                          <div className="text-xs" style={{ color: 'var(--text-muted)' }}>{f.label}</div>
                          <div className="text-sm font-medium" style={{ overflowWrap: 'anywhere' }}>{formatFieldVal(f)}</div>
                        </div>
                      ))}
                    </div>
                  )}
                  {orgDetails.variations?.length > 0 && (
                    <div>
                      <div className="text-xs font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>Variations ({orgDetails.variations.length})</div>
                      <div className="grid grid-cols-2 gap-2">
                        {orgDetails.variations.map(v => (
                          <div key={v.id} className="flex items-center gap-2.5 p-2 rounded-lg" style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}>
                            <ProductThumb src={v.image || viewItem.image} name={v.name} size={40} />
                            <div className="min-w-0">
                              <div className="text-sm font-medium truncate">{v.name}</div>
                              <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                                {(v.customizable || orgDetails?.customizable) && Number(v.quantity || 0) === 0
                                  ? 'Made to order'
                                  : `${v.quantity} in stock`}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-xs py-2" style={{ color: 'var(--text-muted)' }}>No additional organization-specific details found.</p>
              )}
            </div>

            <div>
              <div className="text-xs font-semibold mb-2" style={{ color: 'var(--text-muted)' }}>Sales History ({productTx.length})</div>
              {productTx.length === 0 ? (
                <p className="text-xs py-2" style={{ color: 'var(--text-muted)' }}>No recorded transactions for this product yet.</p>
              ) : (
                <div className="table-wrap">
                  <table className="table-soft">
                    <thead><tr><th>Invoice</th><th>Date</th><th>Customer</th><th style={{ textAlign: 'right' }}>Qty</th><th style={{ textAlign: 'right' }}>Amount</th></tr></thead>
                    <tbody>
                      {productTx.map(tx => {
                        const nameLower = (viewItem.name || '').trim().toLowerCase()
                        const matchedLine = Array.isArray(tx.lineItems)
                          ? tx.lineItems.find(li =>
                              (li.productId && String(li.productId) === String(viewItem.id)) ||
                              (li.name || '').trim().toLowerCase() === nameLower
                            )
                          : null
                        return (
                          <tr key={tx.id}>
                            <td className="font-mono text-xs whitespace-nowrap">{tx.id}</td>
                            <td className="text-xs whitespace-nowrap">{formatDate(tx.date, settings)}</td>
                            <td className="text-xs">{tx.customer || '—'}</td>
                            <td className="text-xs whitespace-nowrap" style={{ textAlign: 'right' }}>{matchedLine ? matchedLine.qty : (tx.items ?? 1)}</td>
                            <td className="text-xs font-semibold whitespace-nowrap" style={{ textAlign: 'right' }}>{peso(matchedLine ? matchedLine.lineTotal : tx.amount)}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 mt-5">
              <button className="btn-ghost" onClick={closeDetail}>Close</button>
            </div>
          </div>
        </div>
      </Portal>}

      {showModal && <Portal>
        <div className="modal-overlay" onClick={() => setShowModal(false)}>
          <div className="card" style={{ width: 'min(480px, 94vw)' }} onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-center mb-4">
              <div>
                <h2 className="font-bold text-lg">{editItem ? 'Edit Product' : 'Add New Product'}</h2>
                <div className="font-mono text-xs" style={{ color: 'var(--primary)' }}>ID: {editItem ? editItem.sku : nextSku(form.org)}</div>
              </div>
              <button onClick={() => setShowModal(false)} style={{ fontSize: 20, color: 'var(--text-muted)', background: 'none', border: 'none', cursor: 'pointer' }}>✕</button>
            </div>
            <div className="mb-3">
              <label className="block text-xs mb-1 font-medium">Product Image</label>
              <div className="flex gap-3 items-stretch">
                <label className="dropzone" onDragOver={e => e.preventDefault()}
                  onDrop={e => { e.preventDefault(); handleImage(e.dataTransfer.files[0]) }}>
                  {form.image
                    ? <img src={form.image} alt="Product preview" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    : <span style={{ fontSize: 11, color: 'var(--text-muted)', textAlign: 'center', lineHeight: 1.4 }}>
                        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--primary)" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" style={{ margin: '0 auto 4px' }}><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
                        Upload or drop
                      </span>}
                  <input type="file" accept="image/*" style={{ display: 'none' }} onChange={e => handleImage(e.target.files[0])} />
                </label>
                <div className="flex-1 flex flex-col gap-2 justify-center">
                  <input value={form.image.startsWith('data:') ? '' : form.image} onChange={e => setForm({ ...form, image: e.target.value })}
                    placeholder={form.image.startsWith('data:') ? 'Uploaded from device' : 'Or paste an image URL'} />
                  {form.image && <button type="button" className="btn-ghost" style={{ padding: '4px 10px', fontSize: 12, alignSelf: 'flex-start' }} onClick={() => setForm({ ...form, image: '' })}>Remove image</button>}
                </div>
              </div>
            </div>
            <div className="mb-3">
              <label className="block text-xs mb-1 font-medium">Product Name *</label>
              <input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="Product name" />
            </div>
            <div className="grid grid-cols-2 gap-3 mb-3">
              <div>
                <label className="block text-xs mb-1 font-medium">Organization</label>
                <select value={form.org} onChange={e => { setCustomCat(false); setForm({ ...form, org: e.target.value, category: categoriesFor(e.target.value)[0] || '', minStock: editItem ? form.minStock : String(thresholdFor(e.target.value)) }) }}>
                  {orgs.map(o => <option key={o.id}>{o.name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs mb-1 font-medium">Category</label>
                {customCat
                  ? <div className="flex gap-1">
                      <input autoFocus value={form.category} onChange={e => setForm({ ...form, category: e.target.value })} placeholder="New category name" />
                      <button type="button" className="btn-ghost" style={{ padding: '4px 8px', fontSize: 12 }} onClick={() => { setCustomCat(false); setForm({ ...form, category: categoriesFor(form.org)[0] || '' }) }}>✕</button>
                    </div>
                  : <select value={form.category} onChange={e => e.target.value === '__new' ? (setCustomCat(true), setForm({ ...form, category: '' })) : setForm({ ...form, category: e.target.value })}>
                      {!categoriesFor(form.org).includes(form.category) && form.category && <option>{form.category}</option>}
                      {categoriesFor(form.org).map(c => <option key={c}>{c}</option>)}
                      <option value="__new">+ Add new category…</option>
                    </select>}
              </div>
            </div>
            <div className="mb-3">
              <label className="block text-xs mb-1 font-medium">Description</label>
              <textarea value={form.desc} onChange={e => setForm({ ...form, desc: e.target.value })} placeholder="Brief product description..." rows={2} />
            </div>
            <div className="grid grid-cols-4 gap-3 mb-4">
              <div>
                <label className="block text-xs mb-1 font-medium">Price (₱)</label>
                <input value={form.retail} onChange={e => setForm({ ...form, retail: e.target.value })} placeholder="0.00" type="number" />
              </div>
              <div>
                <label className="block text-xs mb-1 font-medium">Cost (₱)</label>
                <input value={form.cost} onChange={e => setForm({ ...form, cost: e.target.value })} placeholder="0.00" type="number" />
              </div>
              <div>
                <label className="block text-xs mb-1 font-medium">Stock Qty</label>
                <input value={form.stock} onChange={e => setForm({ ...form, stock: e.target.value })} placeholder="0" type="number" />
              </div>
              <div>
                <label className="block text-xs mb-1 font-medium">Min Stock</label>
                <input value={form.minStock} onChange={e => setForm({ ...form, minStock: e.target.value })} placeholder="10" type="number" />
              </div>
            </div>
            <div className="flex justify-end gap-3">
              <button className="btn-ghost" onClick={() => setShowModal(false)}>Cancel</button>
              <button className="btn-primary" onClick={handleSave}>{editItem ? 'Save Changes' : 'Add Product'}</button>
            </div>
          </div>
        </div>
      </Portal>}
    </div>
  )
}
