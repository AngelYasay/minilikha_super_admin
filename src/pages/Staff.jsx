import { useEffect, useState } from 'react'
import { OrgBadge, StatusBadge, Portal, ConfirmModal, Pagination, useFocusFlash } from '../utils.jsx'
import { PageHeader, Segmented, Icon } from '../ui.jsx'
import { uploadsApi } from '../api/resources.js'
import { formatDate, formatDateTime, getSettings, useAppSettings } from '../settings.js'

const MODULES = ['Products', 'Inventory', 'Transactions', 'Customers', 'Reports', 'Staff', 'Settings']
const ROLES = [
  { name: 'Super Admin', desc: 'Full access to every org and module', grant: () => ({ view: true, edit: true, del: true }) },
  { name: 'Manager', desc: 'Runs assigned orgs; no staff or settings deletes', grant: m => ({ view: true, edit: m !== 'Settings', del: ['Products', 'Inventory'].includes(m) }) },
  { name: 'Inventory Clerk', desc: 'Maintains stock levels and products', grant: m => ({ view: ['Products', 'Inventory', 'Reports'].includes(m), edit: ['Products', 'Inventory'].includes(m), del: false }) },
  { name: 'Cashier', desc: 'Processes sales and customer records', grant: m => ({ view: ['Products', 'Transactions', 'Customers'].includes(m), edit: ['Transactions', 'Customers'].includes(m), del: false }) },
  { name: 'Staff', desc: 'Read-only access to daily operations', grant: m => ({ view: ['Products', 'Inventory', 'Transactions', 'Customers'].includes(m), edit: false, del: false }) },
]
const presetFor = (role) => {
  const r = ROLES.find(x => x.name === role) || ROLES[ROLES.length - 1]
  return Object.fromEntries(MODULES.map(m => [m, r.grant(m)]))
}
const isAdmin = (role) => {
  const r = String(role || '').toLowerCase()
  return r.includes('admin') || r.includes('manager') || r.includes('supervisor')
}
const roleClass = (role) => {
  const r = String(role || '').toLowerCase()
  if (r.includes('super admin')) return 'badge-critical'
  if (r.includes('admin') || r.includes('manager') || r.includes('supervisor')) return 'badge-bead'
  if (r === 'staff') return 'badge-inactive'
  return 'badge-clay'
}

const fmtDate = (d, settings = getSettings()) => d ? formatDate(d, settings) : '—'
const yearsWorking = (d) => {
  if (!d) return '—'
  const dt = new Date(d)
  if (isNaN(dt.getTime())) return '—'
  const months = Math.max(0, Math.floor((Date.now() - dt) / (1000 * 60 * 60 * 24 * 30.44)))
  const y = Math.floor(months / 12), m = months % 12
  return [y && `${y} yr${y > 1 ? 's' : ''}`, m && `${m} mo${m > 1 ? 's' : ''}`].filter(Boolean).join(' ') || 'New hire'
}
function ProfileSection({ title, children }) {
  return <section><div className="text-xs font-bold uppercase tracking-wide mb-2" style={{ color: 'var(--text-muted)', letterSpacing: '0.06em' }}>{title}</div>{children}</section>
}
function InfoRow({ label, value }) {
  return <div className="flex justify-between gap-3 py-1.5 text-sm" style={{ borderBottom: '1px dashed color-mix(in srgb, var(--border) 60%, white)' }}><span style={{ color: 'var(--text-muted)' }}>{label}</span><span className="font-medium text-right" style={{ wordBreak: 'break-word' }}>{value || '—'}</span></div>
}
function Field({ label, children }) {
  return <div><label className="block text-xs mb-1 font-medium">{label}</label>{children}</div>
}

export default function Staff({ staff, setStaff, onSaveStaff, onDeleteStaff, onAssignStaffRole, onToggleStaffStatus, onSyncNow, orgs, toast, adminAvatar = '', adminEmail = '', focus, clearFocus }) {
  const settings = useAppSettings()
  const [brokenPhotos, setBrokenPhotos] = useState({})
  // The signed-in Super Admin's Settings photo is shown on their staff record unless they have a custom photo
  const photoOf = (s) => {
    if (s?.photo) return s.photo
    if (!s || !adminAvatar) return ''
    if (adminEmail && (s.email || '').toLowerCase() === adminEmail.toLowerCase()) return adminAvatar
    if (!adminEmail && s.role === 'Super Admin') return adminAvatar
    return ''
  }
  const face = (s) => {
    const src = photoOf(s)
    if (!src || brokenPhotos[src]) return s.avatar
    return <img src={src} alt={s.name} className="w-full h-full object-cover" onError={() => setBrokenPhotos(prev => ({ ...prev, [src]: true }))} />
  }
  const [selectedId, setSelectedId] = useState(null)
  const [view, setView] = useState('card')
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState('all')
  const [filterOrg, setFilterOrg] = useState('All')
  const [page, setPage] = useState(1)
  const PER_PAGE = 30

  useEffect(() => {
    if (focus?.type !== 'staff' || !focus.id) return
    setGroup('all')
    setQuery('')
    setFilterOrg('All')
    setPage(1)
  }, [focus])

  useFocusFlash(focus, 'staff', clearFocus)
  const selectedStaff = staff.find(s => s.id === selectedId) || null
  const setSelectedStaff = (s) => setSelectedId(s?.id)
  const [showModal, setShowModal] = useState(false)
  const [editItem, setEditItem] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const emptyForm = { name: '', email: '', phone: '', address: '', role: 'Staff', orgs: [], status: 'Active', employment: 'Full-time', hired: '', photo: '', perms: presetFor('Staff') }
  const [form, setForm] = useState(emptyForm)
  const [editTab, setEditTab] = useState('profile')

  const assignRole = async (member, role) => {
    if (onAssignStaffRole) {
      await onAssignStaffRole(member, role, presetFor(role))
      return
    }
    setStaff(staff.map(m => m.id === member.id ? { ...m, role, perms: presetFor(role) } : m))
    toast({ msg: `${member.name} is now ${role}.`, type: 'success' })
  }

  const openAdd = () => { setForm(emptyForm); setEditItem(null); setEditTab('profile'); setShowModal(true) }
  const openEdit = (s) => {
    const basePerms = presetFor(s.role)
    const savedPerms = s.perms && typeof s.perms === 'object' ? s.perms : {}
    const mergedPerms = Object.fromEntries(MODULES.map(m => [
      m,
      {
        view: Boolean(savedPerms[m]?.view ?? basePerms[m].view),
        edit: Boolean(savedPerms[m]?.edit ?? basePerms[m].edit),
        del: Boolean(savedPerms[m]?.del ?? basePerms[m].del),
      },
    ]))
    setForm({
      name: s.name, email: s.email, phone: s.phone || '', address: s.address || '', role: s.role, orgs: [...(s.orgs || [])], status: s.status,
      employment: s.employment || 'Full-time', hired: s.hired || '', photo: s.photo || '',
      perms: mergedPerms,
    })
    setEditItem(s); setEditTab('profile'); setShowModal(true)
  }

  const handlePhoto = async (file) => {
    if (!file) return
    if (!file.type.startsWith('image/')) { toast({ msg: 'Please choose an image file.', type: 'error' }); return }
    if (file.size > 5 * 1024 * 1024) { toast({ msg: 'Image must be 5 MB or smaller.', type: 'error' }); return }
    try {
      const { url } = await uploadsApi.uploadImage(file, 'staff-avatars')
      setForm(f => ({ ...f, photo: url }))
      toast({ msg: 'Staff avatar uploaded.', type: 'success' })
    } catch (err) {
      toast({ msg: err.message || 'Avatar upload failed.', type: 'error' })
    }
  }

  const toggleOrg = (name) => {
    const next = form.orgs.includes(name) ? form.orgs.filter(o => o !== name) : [...form.orgs, name]
    setForm({ ...form, orgs: next })
  }

  const handleSave = async () => {
    if (!form.name.trim()) { setEditTab('profile'); toast({ msg: 'Full name is required.', type: 'error' }); return }
    const initials = form.name.split(' ').map(w => w[0]).join('').toUpperCase().slice(0, 2)
    const record = { ...form, avatar: initials }
    if (onSaveStaff) {
      const ok = await onSaveStaff(record, editItem)
      if (ok) setShowModal(false)
      return
    }
    if (editItem) {
      setStaff(staff.map(s => s.id === editItem.id ? { ...s, ...record } : s))
      toast({ msg: 'Staff member updated.', type: 'success' })
    } else {
      setStaff([...staff, { id: Date.now(), staffId: `STF-${String(staff.reduce((m, s) => Math.max(m, +(s.staffId || '').split('-')[1] || 0), 0) + 1).padStart(3, '0')}`, ...record, last: 'Just now' }])
      toast({ msg: 'Staff member added.', type: 'success' })
    }
    setShowModal(false)
  }

  const handleDelete = async (id) => {
    if (onDeleteStaff) {
      await onDeleteStaff(id)
      if (selectedStaff?.id === id) setSelectedStaff(null)
      setConfirm(null)
      return
    }
    setStaff(staff.filter(s => s.id !== id))
    if (selectedStaff?.id === id) setSelectedStaff(null)
    setConfirm(null)
    toast({ msg: 'Staff member removed.', type: 'success' })
  }

  const toggleStatus = async (s) => {
    if (onToggleStaffStatus) {
      await onToggleStaffStatus(s)
      return
    }
    setStaff(staff.map(m => m.id === s.id ? { ...m, status: m.status === 'Active' ? 'Inactive' : 'Active' } : m))
    toast({ msg: `${s.name} marked as ${s.status === 'Active' ? 'Inactive' : 'Active'}.`, type: 'success' })
  }


  const teamStaff = staff.filter(s => String(s.role || '').trim().toLowerCase() !== 'super admin')
  const admins = teamStaff.filter(s => isAdmin(s.role))
  const visible = teamStaff.filter(s =>
    (group === 'all' || (group === 'admin' ? isAdmin(s.role) : !isAdmin(s.role))) &&
    (filterOrg === 'All' || (s.orgs || []).includes(filterOrg)) &&
    [s.name, s.email, s.role, s.staffId, ...(s.orgs || [])].join(' ').toLowerCase().includes(query.toLowerCase()))
  const pageCount = Math.max(1, Math.ceil(visible.length / PER_PAGE))
  const curPage = Math.min(page, pageCount)
  const paged = visible.slice((curPage - 1) * PER_PAGE, curPage * PER_PAGE)
  const staffId = (s) => s.staffId || `STF-${String(s.id).slice(-3).padStart(3, '0')}`
  const tiles = [
    { key: 'admin', label: 'Admin', count: admins.length, icon: 'shield', bg: 'linear-gradient(135deg, var(--primary-light), color-mix(in srgb, var(--primary-soft) 40%, white))' },
    { key: 'staff', label: 'Staff', count: teamStaff.length - admins.length, icon: 'userPlus', bg: 'linear-gradient(135deg, #FFF6E3, #FDEBC8)' },
    { key: 'all', label: 'All', count: teamStaff.length, icon: 'users', bg: 'linear-gradient(135deg, #F3EEFF, #E6DCFB)' },
  ]

  return (
    <div>
      <PageHeader title="Staff Management" sub="Manage and oversee your team members efficiently.">
        <Segmented options={[['list', <span key="l" className="flex items-center gap-1.5"><Icon name="list" size={13} /> List</span>], ['card', <span key="c" className="flex items-center gap-1.5"><Icon name="grid" size={13} /> Card</span>]]} value={view} onChange={(next) => { setView(next); setPage(1) }} />
      </PageHeader>

      <div className="grid grid-cols-3 gap-4 mb-5 stagger">
        {tiles.map(t => (
          <button key={t.key} onClick={() => { setGroup(t.key); setPage(1) }} className="stat-card text-left"
            style={{ background: t.bg, padding: '16px 18px', outline: group === t.key ? '2px solid var(--primary)' : 'none', outlineOffset: -2 }} aria-pressed={group === t.key}>
            <div className="text-sm font-semibold mb-1">{t.label}</div>
            <div className="flex items-end justify-between">
              <div className="font-extrabold" style={{ fontSize: 28, lineHeight: 1 }}>{t.count}</div>
              <span className="flex items-center justify-center rounded-xl" style={{ width: 40, height: 40, background: 'rgba(255,255,255,0.85)', color: 'var(--text)' }}><Icon name={t.icon} size={19} /></span>
            </div>
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-3 mb-5">
        <div className="relative flex-1" style={{ minWidth: 180 }}>
          <span className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-muted)' }}><Icon name="search" size={16} /></span>
          <input value={query} onChange={e => { setQuery(e.target.value); setPage(1) }} placeholder="Search staff by name, email, position, or organization" style={{ paddingLeft: 38, borderRadius: 12, height: 40 }} aria-label="Search staff" />
        </div>
        <select
          value={filterOrg}
          onChange={e => { setFilterOrg(e.target.value); setPage(1) }}
          aria-label="Filter staff by organization"
          style={{ width: 'auto', height: 40, padding: '6px 12px', fontSize: 13 }}
        >
          <option value="All">Organization: All</option>
          {orgs.map(org => <option key={org.id} value={org.name}>{org.name}</option>)}
        </select>
        <button className="btn-ghost flex items-center justify-center" style={{ width: 40, height: 40, padding: 0, borderRadius: 12, color: 'var(--primary)' }} title="Sync now & reset view" aria-label="Sync now & reset view" onClick={() => { setQuery(''); setGroup('all'); setPage(1); onSyncNow?.() }}><Icon name="refresh" size={17} /></button>
      </div>

      {view === 'card' ? (
        <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))' }}>
          {paged.map(s => (
            <div key={s.id} className="card staff-card" data-focus-id={`staff:${s.id}`}>
              <div className="flex flex-col items-center text-center px-4 pt-6 pb-4">
                <div className="relative mb-3">
                  <div className="flex items-center justify-center rounded-full overflow-hidden text-white font-bold" style={{ width: 84, height: 84, fontSize: 26, background: 'linear-gradient(140deg, var(--primary), var(--primary-dark))', boxShadow: '0 0 0 4px var(--primary-light)' }}>{face(s)}</div>
                  <span className="absolute rounded-full" title={s.status} style={{ right: 4, bottom: 4, width: 14, height: 14, background: s.status === 'Active' ? '#22c55e' : '#cbd5e1', border: '2px solid var(--surface)' }} />
                </div>
                <div className="font-semibold">{s.name}</div>
                <div className="text-xs mb-2" style={{ color: 'var(--text-muted)' }}>{s.role} · {staffId(s)}</div>
                <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold" style={isAdmin(s.role) ? { background: '#dcfce7', color: '#16a34a' } : { background: '#dbeafe', color: '#1d4ed8' }}>{isAdmin(s.role) ? 'Admin' : 'Staff'}</span>
                <div className="text-xs mt-2 truncate w-full" style={{ color: 'var(--text-muted)' }} title={(s.orgs || []).join(', ')}>{orgs.length > 0 && (s.orgs || []).length === orgs.length ? 'All organizations' : (s.orgs || []).join(', ') || 'No organization'}</div>
              </div>
              <div className="actions">
                <button onClick={() => setSelectedStaff(s)} style={{ width: '100%' }}><Icon name="eye" size={15} /> View</button>
              </div>
            </div>
          ))}
          {visible.length === 0 && <p className="text-sm col-span-full text-center py-10" style={{ color: 'var(--text-muted)' }}>No staff match your search.</p>}
        </div>
      ) : (
        <div className="card overflow-x-auto" style={{ padding: 8 }}>
          <table className="table-soft" style={{ minWidth: 900 }}>
            <thead><tr><th>Staff ID</th><th>Staff Member</th><th>Role / Position</th><th>Assigned Org</th><th>Status</th><th>Last Login</th><th style={{ textAlign: 'right' }}>Actions</th></tr></thead>
            <tbody>
              {paged.map(s => (
                <tr key={s.id} data-focus-id={`staff:${s.id}`}>
                  <td className="font-mono text-xs whitespace-nowrap" style={{ color: 'var(--primary)', fontWeight: 600 }}>{staffId(s)}</td>
                  <td>
                    <div className="flex items-center gap-2.5">
                      <div className="w-8 h-8 rounded-full overflow-hidden flex items-center justify-center text-xs font-bold text-white flex-shrink-0" style={{ background: 'var(--primary)' }}>{face(s)}</div>
                      <div className="min-w-0"><div className="font-medium text-sm whitespace-nowrap">{s.name}</div><div className="text-xs whitespace-nowrap" style={{ color: 'var(--text-muted)' }}>{s.email}</div></div>
                    </div>
                  </td>
                  <td>
                    <span className={`${roleClass(s.role)} px-2.5 py-0.5 rounded-full text-xs font-semibold whitespace-nowrap`}>{s.role || 'Staff'}</span>
                  </td>
                  <td><div className="flex flex-col items-start gap-1">{(s.orgs || []).map((o, i) => <span key={i} className="whitespace-nowrap"><OrgBadge name={o} /></span>)}</div></td>
                  <td><StatusBadge s={s.status} /></td>
                  <td className="text-xs whitespace-nowrap">{formatDateTime(s.last, settings)}</td>
                  <td>
                    <div className="flex gap-3 justify-end">
                      <button onClick={() => setSelectedStaff(s)} style={{ color: 'var(--primary)', fontSize: 13, fontWeight: 600 }}>View</button>
                    </div>
                  </td>
                </tr>
              ))}
              {visible.length === 0 && <tr><td colSpan={7} style={{ textAlign: 'center', padding: 24, color: 'var(--text-muted)' }}>No staff match your search.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      <Pagination page={curPage} total={visible.length} perPage={PER_PAGE} onChange={setPage} />

      {selectedStaff && <Portal>
        <div className="modal-overlay" onClick={() => setSelectedStaff(null)}>
          <div className="card staff-profile" style={{ width: 'min(600px, 94vw)', maxHeight: '90vh', overflowY: 'auto', padding: 0 }} onClick={e => e.stopPropagation()} role="dialog" aria-label={`${selectedStaff.name} profile`}>
            <div className="relative px-6 pt-6 pb-5" style={{ background: 'linear-gradient(135deg, var(--primary-light), color-mix(in srgb, var(--primary-soft) 45%, white))' }}>
              <button onClick={() => setSelectedStaff(null)} aria-label="Close" className="absolute top-4 right-4 flex items-center justify-center rounded-full" style={{ width: 32, height: 32, background: 'rgba(255,255,255,0.8)', color: 'var(--text-muted)' }}><Icon name="x" size={16} /></button>
              <div className="flex items-center gap-4 flex-wrap">
                <div className="flex items-center justify-center rounded-full overflow-hidden text-white font-bold flex-shrink-0" style={{ width: 76, height: 76, fontSize: 24, background: 'linear-gradient(140deg, var(--primary), var(--primary-dark))', boxShadow: '0 0 0 4px #fff' }}>{face(selectedStaff)}</div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap"><h2 className="font-extrabold text-xl">{selectedStaff.name}</h2><StatusBadge s={selectedStaff.status} /></div>
                  <div className="text-sm" style={{ color: 'var(--text-muted)' }}>{selectedStaff.role} · {staffId(selectedStaff)}</div>
                  <div className="flex flex-wrap gap-1 mt-2">{(selectedStaff.orgs || []).map(o => <OrgBadge key={o} name={o} />)}</div>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-4 gap-3 px-6 py-4" style={{ borderBottom: '1px solid color-mix(in srgb, var(--border) 55%, white)' }}>
              {[
                ['Years Working', yearsWorking(selectedStaff.hired)],
                ['Date Hired', fmtDate(selectedStaff.hired, settings)],
                ['Employment', selectedStaff.employment || '—'],
                ['Last Login', selectedStaff.last ? formatDateTime(selectedStaff.last, settings) : '—'],
              ].map(([k, v]) => (
                <div key={k}><div className="text-xs" style={{ color: 'var(--text-muted)' }}>{k}</div><div className="text-sm font-semibold">{v}</div></div>
              ))}
            </div>

            <div className="p-6 flex flex-col gap-5">
              <ProfileSection title="Organization & Role">
                <InfoRow label="Organization" value={(selectedStaff.orgs || []).length ? (selectedStaff.orgs || []).join(', ') : '—'} />
                <InfoRow label="Role / Position" value={selectedStaff.role || 'Staff'} />
                <InfoRow label="Access Level" value={isAdmin(selectedStaff.role) ? 'Admin / Management' : 'Staff'} />
              </ProfileSection>
              <ProfileSection title="Contact">
                <InfoRow label="Email" value={selectedStaff.email} />
                <InfoRow label="Phone" value={selectedStaff.phone} />
                <InfoRow label="Address" value={selectedStaff.address} />
              </ProfileSection>
            </div>
          </div>
        </div>
      </Portal>}
    </div>
  )
}
