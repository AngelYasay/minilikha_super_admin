import { useEffect, useState } from 'react'
import OrgSection from './OrgSection.jsx'
import { StatusBadge, Portal, ConfirmModal, Pagination, peso, grossSales, useFocusFlash } from '../utils.jsx'
import { uploadsApi } from '../api/resources.js'
import { formatDate, useAppSettings } from '../settings.js'

export default function Organizations({ orgs, setOrgs, onSaveOrg, onDeleteOrg, onToggleOrgStatus, toast, products, transactions, inventory, openOrg, setPage, openProducts, focus, clearFocus }) {
  const settings = useAppSettings()
  const totalSales = grossSales(transactions)
  const [showModal, setShowModal] = useState(false)
  const [editItem, setEditItem] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const [search, setSearch] = useState('')
  const [filterStatus, setFilterStatus] = useState('All')
  const [page, setCurrentPage] = useState(1)
  const PER_PAGE = 30

  useEffect(() => {
    if (focus?.type !== 'organizations' || !focus.id) return
    setFilterStatus('All')
    setSearch('')
    setCurrentPage(1)
  }, [focus])

  useFocusFlash(focus, 'organizations', clearFocus)
  const emptyForm = { name: '', code: '', category: '', email: '', phone: '', address: '', desc: '', currency: 'PHP', tax: '', threshold: '', cover: '', color: 'bead' }
  const [form, setForm] = useState(emptyForm)

  const filtered = orgs.filter(o =>
    (filterStatus === 'All' || o.status === filterStatus) &&
    o.name.toLowerCase().includes(search.toLowerCase())
  )
  const pageCount = Math.max(1, Math.ceil(filtered.length / PER_PAGE))
  const curPage = Math.min(page, pageCount)
  const paged = filtered.slice((curPage - 1) * PER_PAGE, curPage * PER_PAGE)

  const openAdd = () => { setForm(emptyForm); setEditItem(null); setShowModal(true) }
  const openEdit = (org) => {
    setForm({ name: org.name, code: org.code, category: org.category, email: org.email, phone: org.phone, address: org.address, desc: org.desc, currency: org.currency, tax: org.tax, threshold: org.threshold, cover: org.cover || '', color: org.color || 'bead' })
    setEditItem(org)
    setShowModal(true)
  }

  const handleCover = async (file) => {
    if (!file) return
    if (!file.type.startsWith('image/')) { toast({ msg: 'Please choose an image file.', type: 'error' }); return }
    if (file.size > 5 * 1024 * 1024) { toast({ msg: 'Image must be 5 MB or smaller.', type: 'error' }); return }
    try {
      const { url } = await uploadsApi.uploadImage(file, 'org-covers')
      setForm(f => ({ ...f, cover: url }))
      toast({ msg: 'Cover image uploaded.', type: 'success' })
    } catch (err) {
      toast({ msg: err.message || 'Cover upload failed.', type: 'error' })
    }
  }

  const handleSave = async () => {
    if (!form.name.trim()) { toast({ msg: 'Organization name is required.', type: 'error' }); return }
    if (onSaveOrg) {
      const ok = await onSaveOrg(form, editItem)
      if (ok) setShowModal(false)
      return
    }
    if (editItem) {
      setOrgs(orgs.map(o => o.id === editItem.id ? { ...o, ...form } : o))
      toast({ msg: 'Organization updated successfully.', type: 'success' })
    } else {
      const newOrg = { id: Date.now(), ...form, color: form.color || 'clay', status: 'Active', products: 0, orders: 0, stock: 0, established: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) }
      setOrgs([...orgs, newOrg])
      toast({ msg: 'Organization created successfully.', type: 'success' })
    }
    setShowModal(false)
  }

  const handleDelete = async (id) => {
    if (onDeleteOrg) {
      await onDeleteOrg(id)
      setConfirm(null)
      return
    }
    setOrgs(orgs.filter(o => o.id !== id))
    setConfirm(null)
    toast({ msg: 'Organization deleted.', type: 'success' })
  }

  const toggleStatus = async (org) => {
    if (onToggleOrgStatus) {
      await onToggleOrgStatus(org)
      return
    }
    setOrgs(orgs.map(o => o.id === org.id ? { ...o, status: o.status === 'Active' ? 'Inactive' : 'Active' } : o))
    toast({ msg: `${org.name} marked as ${org.status === 'Active' ? 'Inactive' : 'Active'}.`, type: 'success' })
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-5">
        <div>
          <h1 className="page-title">Organizations</h1>
        </div>
        <button className="btn-primary" onClick={openAdd}>+ Add Organization</button>
      </div>

      <div className="flex flex-col gap-4 mb-7 stagger">
        {orgs.map((org, idx) => (
          <OrgSection key={org.id} index={idx} org={org} orgs={orgs} products={products} transactions={transactions} inventory={inventory} totalSales={totalSales} openOrg={openOrg} setPage={setPage} openProducts={openProducts} />
        ))}
      </div>

      <h2 id="org-manage" className="font-bold mb-3" style={{ fontSize: 17 }}>Manage Organizations</h2>
      <div className="flex flex-wrap gap-2 mb-4">
        <select style={{ width: 'auto', padding: '6px 12px', fontSize: 13 }} value={filterStatus} onChange={e => { setFilterStatus(e.target.value); setCurrentPage(1) }}>
          <option value="All">Status: All</option>
          <option>Active</option>
          <option>Inactive</option>
        </select>
        <div className="flex-1" />
        <input style={{ width: 'min(240px, 100%)' }} placeholder="Search organizations..." value={search} onChange={e => { setSearch(e.target.value); setCurrentPage(1) }} />
      </div>

      <div className="card">
        <table>
          <thead>
            <tr><th>ID</th><th>ORGANIZATION</th><th>STATUS</th><th>PRODUCTS</th><th>SALES</th><th>ESTABLISHED</th><th>ACTIONS</th></tr>
          </thead>
          <tbody>
            {paged.map(org => (
              <tr key={org.id} data-focus-id={`organizations:${org.id}`}>
                <td className="font-mono text-xs" style={{ color: 'var(--primary)', fontWeight: 600 }}>ORG-{String(orgs.indexOf(org) + 1).padStart(3, '0')}</td>
                <td>
                  <div className="flex items-center gap-2">
                    <div style={{ width: 10, height: 10, borderRadius: '50%', flexShrink: 0, background: org.color === 'bead' ? '#e63976' : org.color === 'crochet' ? '#22c55e' : '#3b82f6' }} />
                    <div>
                      <div className="font-medium">{org.name}</div>
                      <div className="text-xs" style={{ color: 'var(--text-muted)' }}>{org.code}</div>
                    </div>
                  </div>
                </td>
                <td>
                  <button onClick={() => toggleStatus(org)} title="Click to toggle status">
                    <StatusBadge s={org.status} />
                  </button>
                </td>
                <td>{products.filter(p => p.org === org.name).length} items</td>
                <td>{peso(grossSales(transactions.filter(t => t.org === org.name)))}</td>
                <td className="text-xs">{formatDate(org.established, settings)}</td>
                <td>
                  <div className="flex gap-3">
                    <button onClick={() => openEdit(org)} title="Edit" style={{ color: 'var(--primary)', fontSize: 13, fontWeight: 600 }}>Edit</button>
                    <button onClick={() => setConfirm(org)} title="Delete" style={{ color: '#dc2626', fontSize: 13, fontWeight: 600 }}>Delete</button>
                  </div>
                </td>
              </tr>
            ))}
            {filtered.length === 0 && (
              <tr><td colSpan={7} style={{ textAlign: 'center', padding: 24, color: 'var(--text-muted)' }}>No organizations found.</td></tr>
            )}
          </tbody>
        </table>
        <Pagination page={curPage} total={filtered.length} perPage={PER_PAGE} onChange={setCurrentPage} />
      </div>

      {confirm && <ConfirmModal msg={`Delete "${confirm.name}"? This cannot be undone.`} onConfirm={() => handleDelete(confirm.id)} onCancel={() => setConfirm(null)} />}

      {showModal && <Portal>
        <div className="modal-overlay" onClick={() => setShowModal(false)}>
          <div className="card" style={{ width: 'min(700px, 94vw)', maxHeight: '90vh', overflowY: 'auto' }} onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-center mb-4">
              <div>
                <h2 className="font-bold text-lg">{editItem ? 'Edit Organization' : 'Add New Organization'}</h2>
                <p className="text-sm" style={{ color: 'var(--text-muted)' }}>Register a new craft business with branding and operational parameters.</p>
              </div>
              <button onClick={() => setShowModal(false)} style={{ fontSize: 20, color: 'var(--text-muted)', background: 'none', border: 'none', cursor: 'pointer' }}>✕</button>
            </div>
            <div className="grid grid-cols-2 gap-6">
              <div>
                <div className="font-semibold text-sm mb-3">Organization Profile</div>
                {[
                  { label: 'Organization Name *', key: 'name', placeholder: 'e.g. Clay Figurines' },
                  { label: 'Accent Color Code *', key: 'code', placeholder: 'e.g. CF-K62' },
                  { label: 'Contact Email *', key: 'email', placeholder: 'contact@org.com' },
                  { label: 'Contact Phone', key: 'phone', placeholder: '+63 912 345 6789' },
                  { label: 'Address', key: 'address', placeholder: 'Branch address' },
                ].map(f => (
                  <div key={f.key} className="mb-3">
                    <label className="block text-xs mb-1 font-medium">{f.label}</label>
                    <input value={form[f.key]} onChange={e => setForm({ ...form, [f.key]: e.target.value })} placeholder={f.placeholder} />
                  </div>
                ))}
                <div className="mb-3">
                  <label className="block text-xs mb-1 font-medium">Business Category *</label>
                  <select value={form.category} onChange={e => setForm({ ...form, category: e.target.value })}>
                    <option value="">Select a category...</option>
                    <option>Crafts & Handmade</option><option>Accessories</option>
                    <option>Home Decor</option><option>Toys & Collectibles</option>
                  </select>
                </div>
                <div className="mb-3">
                  <label className="block text-xs mb-1 font-medium">Description / Notes</label>
                  <textarea value={form.desc} onChange={e => setForm({ ...form, desc: e.target.value })} placeholder="Brief description..." rows={3} />
                </div>
              </div>
              <div>
                <div className="font-semibold text-sm mb-3">Operational Parameters</div>
                <div className="mb-3">
                  <label className="block text-xs mb-1 font-medium">Cover Image</label>
                  <div className="flex gap-3 items-stretch">
                    <label className="dropzone" onDragOver={e => e.preventDefault()}
                      onDrop={e => { e.preventDefault(); handleCover(e.dataTransfer.files[0]) }}>
                      {form.cover
                        ? <img src={form.cover} alt="Cover preview" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                        : <span style={{ fontSize: 11, color: 'var(--text-muted)', textAlign: 'center', lineHeight: 1.4 }}>Upload cover</span>}
                      <input type="file" accept="image/*" style={{ display: 'none' }} onChange={e => handleCover(e.target.files[0])} />
                    </label>
                    <div className="flex-1 flex flex-col gap-2 justify-center">
                      <input value={form.cover?.startsWith('data:') ? '' : (form.cover || '')} onChange={e => setForm({ ...form, cover: e.target.value })}
                        placeholder={form.cover?.startsWith('data:') ? 'Uploaded from device' : 'Or paste cover image URL'} />
                      {form.cover && <button type="button" className="btn-ghost" style={{ padding: '4px 10px', fontSize: 12, alignSelf: 'flex-start' }} onClick={() => setForm({ ...form, cover: '' })}>Remove cover</button>}
                    </div>
                  </div>
                </div>
                <div className="mb-3">
                  <label className="block text-xs mb-1 font-medium">Accent Theme</label>
                  <select value={form.color} onChange={e => setForm({ ...form, color: e.target.value })}>
                    <option value="bead">Rose Pink (Bead)</option>
                    <option value="crochet">Emerald Green (Crochet)</option>
                    <option value="clay">Cobalt Blue (Clay)</option>
                  </select>
                </div>
                <div className="mb-3">
                  <label className="block text-xs mb-1 font-medium">Default Currency *</label>
                  <select value={form.currency} onChange={e => setForm({ ...form, currency: e.target.value })}>
                    <option>PHP</option><option>USD</option>
                  </select>
                </div>
                <div className="mb-3">
                  <label className="block text-xs mb-1 font-medium">Tax Rate %</label>
                  <input value={form.tax} onChange={e => setForm({ ...form, tax: e.target.value })} placeholder="e.g. 12" type="number" />
                </div>
                <div className="mb-3">
                  <label className="block text-xs mb-1 font-medium">Low Stock Threshold</label>
                  <input value={form.threshold} onChange={e => setForm({ ...form, threshold: e.target.value })} placeholder="e.g. 10" type="number" />
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-3 mt-4">
              <button className="btn-ghost" onClick={() => setShowModal(false)}>Cancel</button>
              <button className="btn-primary" onClick={handleSave}>{editItem ? 'Save Changes' : 'Create Organization'}</button>
            </div>
          </div>
        </div>
      </Portal>}
    </div>
  )
}
