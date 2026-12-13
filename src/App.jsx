import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import Layout from './Layout.jsx'
import { AppSkeleton, PageSkeleton } from './Skeleton.jsx'
import { Toast } from './utils.jsx'
import LoginPage from './pages/Login.jsx'
import { EMPTY_PROFILE } from './account.js'
import { authApi } from './api/auth.js'
import { clearAuthToken, getAuthToken, setUnauthorizedHandler } from './api/client.js'
import {
  DEFAULT_SETTINGS,
  loadSettings,
  parseSessionTimeoutMs,
  saveBusinessSettings,
  saveSystemSettings,
  setSettingsState,
} from './settings.js'
import {
  activityLogsApi,
  categoriesApi,
  customersApi,
  inventoryApi,
  materialsApi,
  notificationsApi,
  orgsApi,
  productsApi,
  settingsApi,
  staffApi,
  suppliersApi,
  syncApi,
  transactionsApi,
} from './api/resources.js'

const Dashboard = lazy(() => import('./pages/Dashboard.jsx'))
const OrgDashboard = lazy(() => import('./pages/OrgDashboard.jsx'))
const Organizations = lazy(() => import('./pages/Organizations.jsx'))
const Products = lazy(() => import('./pages/Products.jsx'))
const Customers = lazy(() => import('./pages/Customers.jsx'))
const Transactions = lazy(() => import('./pages/Transactions.jsx'))
const Inventory = lazy(() => import('./pages/Inventory.jsx'))
const Reports = lazy(() => import('./pages/Reports.jsx'))
const Staff = lazy(() => import('./pages/Staff.jsx'))
const NotificationsPage = lazy(() => import('./pages/Notifications.jsx'))
const Settings = lazy(() => import('./pages/Settings.jsx'))

const API_BASE = (import.meta.env.VITE_API_URL || '/api').replace(/\/+$/, '')

const LANDING_MAP = {
  Dashboard: 'dashboard',
  Products: 'products',
  Inventory: 'inventory',
  Transactions: 'transactions',
  Reports: 'reports',
}

function useDelayedFlag(active, delay = 200) {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (!active) {
      setVisible(false)
      return
    }
    const timer = setTimeout(() => setVisible(true), delay)
    return () => clearTimeout(timer)
  }, [active, delay])
  return visible
}

export default function App() {
  const [booting, setBooting] = useState(() => Boolean(getAuthToken()))
  const [loadingData, setLoadingData] = useState(false)
  const [authed, setAuthed] = useState(false)
  const [page, setPage] = useState('dashboard')
  const [toast, setToast] = useState(null)
  const showBootSkeleton = useDelayedFlag(booting, 200)

  // Shared state lifted to root so all pages share the same data
  const [orgs, setOrgs] = useState([])
  const [products, setProducts] = useState([])
  const [categories, setCategories] = useState({})
  const [customers, setCustomers] = useState([])
  const [transactions, setTransactions] = useState([])
  const [inventory, setInventory] = useState([])
  const [staff, setStaff] = useState([])
  const [materials, setMaterials] = useState([])
  const [suppliers, setSuppliers] = useState([])
  const [appSettings, setAppSettings] = useState(DEFAULT_SETTINGS)
  const [activityLogs, setActivityLogs] = useState([])

  const [avatar, setAvatar] = useState('')
  const [account, setAccount] = useState(EMPTY_PROFILE)
  const [productOrg, setProductOrg] = useState('All')
  const [orgDash, setOrgDash] = useState(null)
  const [notifications, setNotifications] = useState([])
  const [focus, setFocus] = useState(null)
  const clearFocus = useCallback(() => setFocus(null), [])

  const toastTimerRef = useRef(null)
  const showToast = useCallback((t) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    setToast(t)
    toastTimerRef.current = setTimeout(() => {
      setToast(null)
      toastTimerRef.current = null
    }, 3500)
  }, [])

  const refreshAux = useCallback(async () => {
    try {
      const [notifRes, settingsRes] = await Promise.all([
        notificationsApi.list(),
        loadSettings(),
      ])
      setNotifications(notifRes.notifications || [])
      if (settingsRes.settings) setAppSettings(settingsRes.settings)
      if (settingsRes.activityLogs) setActivityLogs(settingsRes.activityLogs)
    } catch {}
  }, [])

  const loadAllData = useCallback(async (applyLanding = false, { silent = false, includeSecondary = false } = {}) => {
    if (!silent) setLoadingData(true)
    try {
      const orgsRes = await orgsApi.list()
      const prodsRes = await productsApi.list()
      const invRes = await inventoryApi.list()
      const matRes = await materialsApi.list()
      const txRes = await transactionsApi.list({ summary: true })
      const settingsRes = await loadSettings()

      setOrgs(orgsRes.organizations || [])
      setProducts(prodsRes.products || [])
      setInventory(invRes.items || [])
      setMaterials(matRes.items || [])
      setTransactions(txRes.transactions || [])

      if (settingsRes.profile) {
        setAccount(settingsRes.profile)
        setAvatar(settingsRes.profile.avatarUrl || '')
      }
      if (settingsRes.settings) {
        setAppSettings(setSettingsState(settingsRes.settings))
        if (applyLanding && settingsRes.settings.landing && LANDING_MAP[settingsRes.settings.landing]) {
          setPage(LANDING_MAP[settingsRes.settings.landing])
        }
      }
      setActivityLogs(settingsRes.activityLogs || [])

      const loadSecondary = async () => {
        const [catsRes, custRes, staffRes, suppliersRes, notifRes] = await Promise.all([
          categoriesApi.list(),
          customersApi.list(),
          staffApi.list(),
          suppliersApi.list(),
          notificationsApi.list(),
        ])
        setCategories(catsRes.categories || {})
        setCustomers(custRes.customers || [])
        setStaff(staffRes.staff || [])
        setSuppliers(suppliersRes.suppliers || [])
        setNotifications(notifRes.notifications || [])
      }

      if (includeSecondary) {
        await loadSecondary()
      } else {
        void loadSecondary().catch(err => {
          showToast({ msg: err.message || 'Some workspace data loaded slowly. Please refresh.', type: 'error' })
        })
      }
    } catch (err) {
      if (!silent) showToast({ msg: err.message || 'Failed to load workspace data.', type: 'error' })
    } finally {
      if (!silent) setLoadingData(false)
    }
  }, [showToast])

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthed(false)
      setAccount(EMPTY_PROFILE)
      setAvatar('')
      showToast({ msg: 'Your session expired. Please sign in again.', type: 'error' })
    })
  }, [showToast])

  useEffect(() => {
    const token = getAuthToken()
    if (!token) {
      setBooting(false)
      return
    }
    authApi.me()
      .then(async (data) => {
        if (data?.user) {
          setAccount(data.user)
          setAvatar(data.user.avatarUrl || '')
          setAuthed(true)
          await loadAllData(true)
        } else {
          clearAuthToken()
          setAuthed(false)
          setAccount(EMPTY_PROFILE)
          setAvatar('')
          showToast({ msg: 'Session could not be restored. Please sign in again.', type: 'error' })
        }
      })
      .catch((err) => {
        clearAuthToken()
        setAuthed(false)
        setAccount(EMPTY_PROFILE)
        setAvatar('')
        showToast({ msg: err?.message || 'Session could not be restored. Please sign in again.', type: 'error' })
      })
      .finally(() => {
        setBooting(false)
      })
  }, [loadAllData])

  // Real-time sync across tabs, code reloads & Supabase Realtime via SSE
  const pendingTablesRef = useRef(new Set())
  const pendingNoticeRef = useRef(null)
  const syncTimerRef = useRef(null)
  const bootIdRef = useRef(null)
  const hadDisconnectRef = useRef(false)
  const recentLocalWriteRef = useRef({ key: '', ts: 0 })
  const loadAllDataRef = useRef(loadAllData)
  const accountRef = useRef(account)
  useEffect(() => { loadAllDataRef.current = loadAllData }, [loadAllData])
  useEffect(() => { accountRef.current = account }, [account])

  const markLocalWrite = (table, recordId = '') => {
    recentLocalWriteRef.current = { key: `${table}:${recordId}`, ts: Date.now() }
  }

  const findOrgId = useCallback((ref) => {
    if (!ref) return undefined
    return orgs.find(o => o.id === ref || o.name === ref)?.id
  }, [orgs])

  const findOrgIds = useCallback((refs = []) => {
    if (!Array.isArray(refs)) return []
    return refs.map(r => findOrgId(r)).filter(Boolean)
  }, [findOrgId])

  useEffect(() => {
    if (!authed) return
    const token = getAuthToken()
    if (!token) return

    const flushSync = async () => {
      const tables = new Set(pendingTablesRef.current)
      pendingTablesRef.current.clear()
      if (tables.has('*')) {
        await loadAllDataRef.current(false, { silent: true })
        return
      }
      try {
        const tasks = []
        if (tables.has('organizations')) tasks.push(orgsApi.list().then(r => setOrgs(r.organizations || [])))
        if (tables.has('products')) tasks.push(productsApi.list().then(r => setProducts(r.products || [])))
        if (tables.has('product_categories')) tasks.push(categoriesApi.list().then(r => setCategories(r.categories || {})))
        if (tables.has('inventory_items') || tables.has('products')) tasks.push(inventoryApi.list().then(r => setInventory(r.items || [])))
        if (tables.has('raw_materials') || tables.has('materials')) tasks.push(materialsApi.list().then(r => setMaterials(r.items || [])))
        if (tables.has('customers')) tasks.push(customersApi.list().then(r => setCustomers(r.customers || [])))
        if (tables.has('transactions') || tables.has('transaction_items')) tasks.push(transactionsApi.list().then(r => setTransactions(r.transactions || [])))
        if (tables.has('staff')) tasks.push(staffApi.list().then(r => setStaff(r.staff || [])))
        if (tables.has('suppliers')) tasks.push(suppliersApi.list().then(r => setSuppliers(r.suppliers || [])))
        if (tables.has('notifications')) tasks.push(notificationsApi.list().then(r => setNotifications(r.notifications || [])))
        if (tables.has('app_settings') || tables.has('admin_users')) {
          tasks.push(loadSettings().then(r => {
            if (r.profile) { setAccount(r.profile); setAvatar(r.profile.avatarUrl || '') }
            if (r.settings) setAppSettings(r.settings)
            if (r.activityLogs && !tables.has('activity_logs')) setActivityLogs(r.activityLogs)
          }))
        }
        if (tables.has('activity_logs')) {
          tasks.push(activityLogsApi.list().then(r => setActivityLogs(r.activityLogs || [])))
        }
        await Promise.all(tasks)
      } catch {}
    }

    const es = new EventSource(`${API_BASE}/events?token=${encodeURIComponent(token)}`)
    es.onerror = () => {
      hadDisconnectRef.current = true
    }
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data)
        if (msg?.type === 'connected') {
          const prevBootId = bootIdRef.current
          if (msg.bootId) bootIdRef.current = msg.bootId
          if ((prevBootId && msg.bootId && prevBootId !== msg.bootId) || hadDisconnectRef.current) {
            hadDisconnectRef.current = false
            loadAllDataRef.current(false, { silent: true })
          }
          return
        }
        if (!msg?.table) return
        if (msg.eventType === 'DELETE') {
          if (msg.table === 'notifications') {
            if (msg.recordId === 'all') setNotifications([])
            else if (msg.recordId) setNotifications(curr => curr.filter(n => String(n.id) !== String(msg.recordId)))
          } else if (msg.table === 'activity_logs') {
            if (msg.recordId === 'all') setActivityLogs([])
            else if (msg.recordId) setActivityLogs(curr => curr.filter(l => String(l.id) !== String(msg.recordId)))
          }
        }
        pendingTablesRef.current.add(msg.table)

        clearTimeout(syncTimerRef.current)
        syncTimerRef.current = setTimeout(flushSync, 150)
      } catch {}
    }

    return () => {
      clearTimeout(syncTimerRef.current)
      es.close()
    }
  }, [authed, showToast])

  // Refetch silently when returning to window / tab or reconnecting online
  useEffect(() => {
    if (!authed) return
    let lastRefetchAt = 0
    const refreshOnResume = () => {
      if (document.visibilityState === 'hidden') return
      const now = Date.now()
      if (now - lastRefetchAt < 3000) return
      lastRefetchAt = now
      loadAllDataRef.current(false, { silent: true })
    }
    window.addEventListener('focus', refreshOnResume)
    window.addEventListener('online', refreshOnResume)
    document.addEventListener('visibilitychange', refreshOnResume)
    const autoPoll = setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadAllDataRef.current(false, { silent: true, includeSecondary: true })
      }
    }, 20000)
    return () => {
      clearInterval(autoPoll)
      window.removeEventListener('focus', refreshOnResume)
      window.removeEventListener('online', refreshOnResume)
      document.removeEventListener('visibilitychange', refreshOnResume)
    }
  }, [authed])

  const handleSyncNow = async () => {
    try {
      await syncApi.syncNow()
      await loadAllData(false, { silent: true, includeSecondary: true })
      showToast({ msg: 'Synced latest data from all organizations.', type: 'success' })
    } catch (err) {
      showToast({ msg: err.message || 'Sync failed.', type: 'error' })
    }
  }

  const handleLogin = async (user) => {
    setAccount(user || EMPTY_PROFILE)
    setAvatar(user?.avatarUrl || '')
    setAuthed(true)
    await loadAllData(true)
  }

  const handleLogout = async () => {
    await authApi.logout()
    setAuthed(false)
    setPage('dashboard')
    setAccount(EMPTY_PROFILE)
    setAvatar('')
  }

  // Organization handlers
  const handleSaveOrg = async (form, editItem) => {
    try {
      if (editItem) {
        const { organization } = await orgsApi.update(editItem.id, form)
        setOrgs(prev => prev.map(o => o.id === editItem.id ? organization : o))
        showToast({ msg: 'Organization updated successfully.', type: 'success' })
      } else {
        const { organization } = await orgsApi.create(form)
        setOrgs(prev => [...prev, organization])
        showToast({ msg: 'Organization created successfully.', type: 'success' })
      }
      refreshAux()
      return true
    } catch (err) {
      showToast({ msg: err.message || 'Failed to save organization.', type: 'error' })
      return false
    }
  }

  const handleDeleteOrg = async (id) => {
    const snapshot = orgs
    try {
      await orgsApi.remove(id)
      setOrgs(prev => prev.filter(o => o.id !== id))
      showToast({ msg: 'Organization deleted.', type: 'success' })
      refreshAux()
    } catch (err) {
      setOrgs(snapshot)
      showToast({ msg: err.message || 'Failed to delete organization.', type: 'error' })
    }
  }

  const handleToggleOrgStatus = async (org) => {
    const nextStatus = org.status === 'Active' ? 'Inactive' : 'Active'
    try {
      const { organization } = await orgsApi.update(org.id, { status: nextStatus })
      setOrgs(prev => prev.map(o => o.id === org.id ? organization : o))
      showToast({ msg: `${org.name} marked as ${nextStatus}.`, type: 'success' })
    } catch (err) {
      showToast({ msg: err.message || 'Failed to update organization status.', type: 'error' })
    }
  }

  // Product handlers
  const handleSaveProduct = async (clean, editItem) => {
    try {
      const payload = { ...clean, orgId: clean.orgId || findOrgId(clean.org) }
      if (editItem) {
        markLocalWrite('products', editItem.id)
        const { product } = await productsApi.update(editItem.id, payload)
        setProducts(prev => prev.map(p => p.id === editItem.id ? product : p))
        showToast({ msg: 'Product updated.', type: 'success' })
      } else {
        const { product } = await productsApi.create(payload)
        setProducts(prev => [product, ...prev])
        showToast({ msg: 'Product added successfully.', type: 'success' })
      }
      if (clean.category && clean.org) {
        setCategories(prev => ({
          ...prev,
          [clean.org]: [...new Set([...(prev[clean.org] || []), clean.category])],
        }))
      }
      refreshAux()
      return true
    } catch (err) {
      showToast({ msg: err.message || 'Failed to save product.', type: 'error' })
      return false
    }
  }

  const handleDeleteProduct = async (id) => {
    const snapshot = products
    try {
      await productsApi.remove(id)
      setProducts(prev => prev.filter(p => p.id !== id))
      showToast({ msg: 'Product deleted.', type: 'success' })
      refreshAux()
    } catch (err) {
      setProducts(snapshot)
      showToast({ msg: err.message || 'Failed to delete product.', type: 'error' })
    }
  }

  // Inventory & Materials handlers
  const handleSaveInventory = async (payload, editItem, isRaw) => {
    const api = isRaw ? materialsApi : inventoryApi
    const setter = isRaw ? setMaterials : setInventory
    try {
      const reqBody = { ...payload, orgId: payload.orgId || findOrgId(payload.org) }
      if (editItem) {
        markLocalWrite(isRaw ? 'raw_materials' : 'inventory_items', editItem.id)
        const { item } = await api.update(editItem.id, reqBody)
        setter(prev => prev.map(i => i.id === editItem.id ? item : i))
        showToast({ msg: isRaw ? 'Raw material updated.' : 'Inventory item updated.', type: 'success' })
      } else {
        const { item } = await api.create(reqBody)
        setter(prev => [item, ...prev])
        showToast({ msg: isRaw ? 'Raw material added.' : 'Inventory item added.', type: 'success' })
      }
      refreshAux()
      return true
    } catch (err) {
      showToast({ msg: err.message || 'Failed to save item.', type: 'error' })
      return false
    }
  }

  const handleRestockInventory = async (id, quantity, isRaw) => {
    const api = isRaw ? materialsApi : inventoryApi
    const setter = isRaw ? setMaterials : setInventory
    try {
      const { item } = await api.restock(id, quantity)
      setter(prev => prev.map(i => i.id === id ? item : i))
      showToast({ msg: `Restocked ${item.name} (+${quantity}).`, type: 'success' })
      refreshAux()
      return true
    } catch (err) {
      showToast({ msg: err.message || 'Failed to restock.', type: 'error' })
      return false
    }
  }

  const handleDeleteInventory = async (id, isRaw) => {
    const api = isRaw ? materialsApi : inventoryApi
    const setter = isRaw ? setMaterials : setInventory
    try {
      await api.remove(id)
      setter(prev => prev.filter(i => i.id !== id))
      showToast({ msg: isRaw ? 'Raw material removed.' : 'Item removed from inventory.', type: 'success' })
      refreshAux()
    } catch (err) {
      showToast({ msg: err.message || 'Failed to remove item.', type: 'error' })
    }
  }

  // Customer handlers
  const handleSaveCustomer = async (form, editItem) => {
    try {
      const orgIds = form.orgIds || findOrgIds(form.orgs)
      const payload = { ...form, orgIds, orgId: form.orgId || orgIds[0] }
      if (editItem) {
        markLocalWrite('customers', editItem.id)
        const { customer } = await customersApi.update(editItem.id, payload)
        setCustomers(prev => prev.map(c => c.id === editItem.id ? customer : c))
        showToast({ msg: 'Customer updated.', type: 'success' })
      } else {
        const { customer } = await customersApi.create(payload)
        setCustomers(prev => [customer, ...prev])
        showToast({ msg: 'Customer added successfully.', type: 'success' })
      }
      refreshAux()
      return true
    } catch (err) {
      showToast({ msg: err.message || 'Failed to save customer.', type: 'error' })
      return false
    }
  }

  const handleDeleteCustomer = async (id) => {
    try {
      await customersApi.remove(id)
      setCustomers(prev => prev.filter(c => c.id !== id))
      showToast({ msg: 'Customer removed.', type: 'success' })
      refreshAux()
    } catch (err) {
      showToast({ msg: err.message || 'Failed to delete customer.', type: 'error' })
    }
  }

  // Transaction handlers
  const handleRecordSale = async (tx) => {
    try {
      const payload = { ...tx, orgId: tx.orgId || findOrgId(tx.org) }
      const { transaction } = await transactionsApi.create(payload)
      setTransactions(prev => [transaction, ...prev])
      const [orgsRes, prodsRes, invRes, custRes, notifRes, settingsRes] = await Promise.all([
        orgsApi.list(),
        productsApi.list(),
        inventoryApi.list(),
        customersApi.list(),
        notificationsApi.list(),
        settingsApi.get(),
      ])
      setOrgs(orgsRes.organizations || [])
      setProducts(prodsRes.products || [])
      setInventory(invRes.items || [])
      setCustomers(custRes.customers || [])
      setNotifications(notifRes.notifications || [])
      setActivityLogs(settingsRes.activityLogs || [])
      return transaction
    } catch (err) {
      showToast({ msg: err.message || 'Failed to record sale.', type: 'error' })
      return null
    }
  }

  const handleUpdateTxStatus = async (txId, status) => {
    try {
      const { transaction } = await transactionsApi.updateStatus(txId, status)
      setTransactions(prev => prev.map(t => t.id === txId ? transaction : t))
      refreshAux()
      return true
    } catch (err) {
      showToast({ msg: err.message || 'Failed to update status.', type: 'error' })
      return false
    }
  }

  const handleDeleteTx = async (txId) => {
    try {
      await transactionsApi.remove(txId)
      setTransactions(prev => prev.filter(t => t.id !== txId))
      refreshAux()
      return true
    } catch (err) {
      showToast({ msg: err.message || 'Failed to delete transaction.', type: 'error' })
      return false
    }
  }

  // Staff handlers
  const handleSaveStaff = async (record, editItem) => {
    try {
      const orgIds = record.orgIds || findOrgIds(record.orgs)
      const payload = { ...record, orgIds, orgId: record.orgId || orgIds[0] }
      if (editItem) {
        markLocalWrite('staff', editItem.id)
        const { staff: saved } = await staffApi.update(editItem.id, payload)
        setStaff(prev => prev.map(s => s.id === editItem.id ? saved : s))
        showToast({ msg: 'Staff member updated.', type: 'success' })
      } else {
        const { staff: saved } = await staffApi.create(payload)
        setStaff(prev => [...prev, saved])
        showToast({ msg: 'Staff member added.', type: 'success' })
      }
      refreshAux()
      return true
    } catch (err) {
      showToast({ msg: err.message || 'Failed to save staff member.', type: 'error' })
      return false
    }
  }

  const handleDeleteStaff = async (id) => {
    try {
      await staffApi.remove(id)
      setStaff(prev => prev.filter(s => s.id !== id))
      showToast({ msg: 'Staff member removed.', type: 'success' })
      refreshAux()
    } catch (err) {
      showToast({ msg: err.message || 'Failed to remove staff member.', type: 'error' })
    }
  }

  const handleAssignStaffRole = async (member, role, perms) => {
    try {
      const { staff: saved } = await staffApi.update(member.id, { role, perms })
      setStaff(prev => prev.map(m => m.id === member.id ? saved : m))
      showToast({ msg: `${member.name} is now ${role}.`, type: 'success' })
      refreshAux()
    } catch (err) {
      showToast({ msg: err.message || 'Failed to update role.', type: 'error' })
    }
  }

  const handleToggleStaffStatus = async (member) => {
    const nextStatus = member.status === 'Active' ? 'Inactive' : 'Active'
    try {
      const { staff: saved } = await staffApi.update(member.id, { status: nextStatus })
      setStaff(prev => prev.map(m => m.id === member.id ? saved : m))
      showToast({ msg: `${member.name} marked as ${nextStatus}.`, type: 'success' })
    } catch (err) {
      showToast({ msg: err.message || 'Failed to update status.', type: 'error' })
    }
  }

  // Notification handlers with rollback on API failure
  const handleMarkNotificationRead = async (id) => {
    const prev = notifications
    setNotifications(curr => curr.map(n => n.id === id ? { ...n, unread: false } : n))
    try {
      const { notification } = await notificationsApi.markRead(id)
      setNotifications(curr => curr.map(n => n.id === id ? notification : n))
    } catch (err) {
      setNotifications(prev)
      showToast({ msg: err.message || 'Failed to update notification.', type: 'error' })
    }
  }

  const handleMarkAllRead = async () => {
    const prev = notifications
    setNotifications(curr => curr.map(n => ({ ...n, unread: false })))
    try {
      await notificationsApi.markAllRead()
    } catch (err) {
      setNotifications(prev)
      showToast({ msg: err.message || 'Failed to mark all as read.', type: 'error' })
    }
  }

  const handleDeleteNotification = async (id) => {
    const prev = notifications
    setNotifications(curr => curr.filter(n => n.id !== id))
    try {
      await notificationsApi.remove(id)
    } catch (err) {
      setNotifications(prev)
      showToast({ msg: err.message || 'Failed to delete notification.', type: 'error' })
    }
  }

  const handleDeleteAllNotifications = async () => {
    const prev = notifications
    setNotifications([])
    try {
      await notificationsApi.removeAll()
    } catch (err) {
      setNotifications(prev)
      showToast({ msg: err.message || 'Failed to delete notifications.', type: 'error' })
    }
  }

  const handleDeleteActivityLog = async (id) => {
    const prev = activityLogs
    setActivityLogs(curr => curr.filter(l => l.id !== id))
    try {
      await activityLogsApi.remove(id)
    } catch (err) {
      setActivityLogs(prev)
      showToast({ msg: err.message || 'Failed to delete activity log.', type: 'error' })
    }
  }

  const handleDeleteAllActivityLogs = async () => {
    const prev = activityLogs
    setActivityLogs([])
    try {
      await activityLogsApi.removeAll()
    } catch (err) {
      setActivityLogs(prev)
      showToast({ msg: err.message || 'Failed to delete activity logs.', type: 'error' })
    }
  }

  // Idle session timeout enforced on both browser and server
  useEffect(() => {
    if (!authed) return
    const timeoutMs = parseSessionTimeoutMs(appSettings.session)
    let timerId = null

    const expireSession = () => {
      authApi.logout().catch(() => {})
      clearAuthToken()
      setAuthed(false)
      setAccount(EMPTY_PROFILE)
      setAvatar('')
      showToast({ msg: 'Session timed out due to inactivity. Please sign in again.', type: 'error' })
    }

    const resetTimer = () => {
      if (timerId) clearTimeout(timerId)
      timerId = setTimeout(expireSession, timeoutMs)
    }

    const events = ['mousemove', 'keydown', 'click', 'scroll', 'touchstart']
    events.forEach(ev => window.addEventListener(ev, resetTimer, { passive: true }))
    resetTimer()

    return () => {
      if (timerId) clearTimeout(timerId)
      events.forEach(ev => window.removeEventListener(ev, resetTimer))
    }
  }, [authed, appSettings.session, showToast])

  // Settings handlers
  const handleSaveBusiness = async ({ scope, biz, invoicePrefix, taxRate, threshold, fiscal }) => {
    const { settings } = await saveBusinessSettings({ scope, biz, invoicePrefix, taxRate, threshold, fiscal })
    setAppSettings(settings)
    const { organizations } = await orgsApi.list()
    setOrgs(organizations || [])
    refreshAux()
  }

  const handleSaveSystem = async (prefs) => {
    const { settings } = await saveSystemSettings(prefs)
    setAppSettings(settings)
    refreshAux()
  }

  const isPageLoading = loadingData && orgs.length === 0
  const showPageSkeleton = useDelayedFlag(isPageLoading, 200)

  if (booting) {
    return showBootSkeleton
      ? <AppSkeleton page={page} />
      : <div className="min-h-screen" style={{ background: 'var(--bg)' }} aria-busy="true" />
  }

  if (!authed) {
    return (
      <>
        <LoginPage onLogin={handleLogin} />
        {toast && <Toast msg={toast.msg} type={toast.type} onClose={() => setToast(null)} />}
      </>
    )
  }

  const handleNav = (p) => {
    if (p === 'login') {
      handleLogout()
    } else {
      if (p === 'products') setProductOrg('All')
      setPage(p)
    }
  }

  const openOrg = (name) => { setOrgDash(name); setPage('org-dashboard') }
  const openProducts = (org) => { setProductOrg(org); setPage('products') }

  const openSearchResult = (r) => {
    if (!r) return
    if (r.org) {
      openOrg(r.org)
      return
    }
    if (r.page === 'products') setProductOrg('All')
    setPage(r.page)
    if (r.focusId) {
      setFocus({ type: r.focusType || r.page, id: String(r.focusId), tab: r.tab || null, _ts: Date.now() })
    } else {
      setFocus(null)
    }
  }

  const openNotification = (n) => {
    if (!n) return
    if (n.unread) handleMarkNotificationRead(n.id)
    const targetPage = n.nav || n.refType || 'dashboard'
    if (targetPage === 'products') setProductOrg('All')
    setPage(targetPage)
    if (n.refId) {
      setFocus({ type: n.refType || n.nav, id: String(n.refId), tab: n.refTab || null, _ts: Date.now() })
    } else {
      setFocus(null)
    }
  }

  const renderPage = () => {
    if (isPageLoading) {
      return showPageSkeleton ? <PageSkeleton page={page} /> : <div aria-busy="true" />
    }

    switch (page) {
      case 'dashboard':     return <Dashboard setPage={setPage} orgs={orgs} products={products} transactions={transactions} inventory={inventory} customers={customers} openOrg={openOrg} />
      case 'org-dashboard': return <OrgDashboard orgName={orgDash || orgs[0]?.name} orgs={orgs} products={products} transactions={transactions} inventory={inventory} customers={customers} setPage={setPage} setOrgDash={(name) => { setOrgDash(name) }} openProducts={openProducts} />
      case 'organizations': return <Organizations orgs={orgs} setOrgs={setOrgs} onSaveOrg={handleSaveOrg} onDeleteOrg={handleDeleteOrg} onToggleOrgStatus={handleToggleOrgStatus} toast={showToast} products={products} transactions={transactions} inventory={inventory} openOrg={openOrg} setPage={setPage} openProducts={openProducts} focus={focus} clearFocus={clearFocus} />
      case 'products':      return <Products key={productOrg} initialOrg={productOrg} products={products} setProducts={setProducts} categories={categories} transactions={transactions} onSaveProduct={handleSaveProduct} onDeleteProduct={handleDeleteProduct} orgs={orgs} toast={showToast} focus={focus} clearFocus={clearFocus} />
      case 'customers':     return <Customers customers={customers} setCustomers={setCustomers} onSaveCustomer={handleSaveCustomer} onDeleteCustomer={handleDeleteCustomer} orgs={orgs} toast={showToast} transactions={transactions} focus={focus} clearFocus={clearFocus} />
      case 'transactions':  return <Transactions transactions={transactions} setTransactions={setTransactions} orgs={orgs} products={products} customers={customers} toast={showToast} invoicePrefix={appSettings.invoicePrefix} onRecordSale={handleRecordSale} onUpdateTxStatus={handleUpdateTxStatus} onDeleteTx={handleDeleteTx} focus={focus} clearFocus={clearFocus} />
      case 'inventory':     return <Inventory products={products} inventory={inventory} setInventory={setInventory} materials={materials} setMaterials={setMaterials} suppliers={suppliers} onSaveInventory={handleSaveInventory} onRestockInventory={handleRestockInventory} onDeleteInventory={handleDeleteInventory} orgs={orgs} toast={showToast} focus={focus} clearFocus={clearFocus} />
      case 'reports':       return <Reports customers={customers} orgs={orgs} transactions={transactions} products={products} inventory={inventory} toast={showToast} />
      case 'staff':         return <Staff staff={staff} setStaff={setStaff} onSaveStaff={handleSaveStaff} onDeleteStaff={handleDeleteStaff} onAssignStaffRole={handleAssignStaffRole} onToggleStaffStatus={handleToggleStaffStatus} onSyncNow={handleSyncNow} orgs={orgs} toast={showToast} adminAvatar={avatar} adminEmail={account.email} focus={focus} clearFocus={clearFocus} />
      case 'notifications': return <NotificationsPage notifications={notifications} setNotifications={setNotifications} onMarkNotificationRead={handleMarkNotificationRead} onMarkAllRead={handleMarkAllRead} onDeleteNotification={handleDeleteNotification} onDeleteAllNotifications={handleDeleteAllNotifications} setPage={setPage} openNotification={openNotification} />
      case 'settings':      return <Settings toast={showToast} orgs={orgs} avatar={avatar} setAvatar={setAvatar} account={account} setAccount={setAccount} appSettings={appSettings} onSaveBusiness={handleSaveBusiness} onSaveSystem={handleSaveSystem} activityLogs={activityLogs} onDeleteActivityLog={handleDeleteActivityLog} onDeleteAllActivityLogs={handleDeleteAllActivityLogs} />
      default:              return <Dashboard setPage={setPage} orgs={orgs} products={products} transactions={transactions} inventory={inventory} customers={customers} openOrg={openOrg} />
    }
  }

  return (
    <Layout account={account} avatar={avatar} page={page} setPage={handleNav} openOrg={openOrg} onSelectSearchResult={openSearchResult} data={{ orgs, products, customers, transactions, inventory, materials, staff }} toast={toast} setToast={setToast} notifications={notifications} setNotifications={setNotifications} onMarkNotificationRead={handleMarkNotificationRead} onMarkAllRead={handleMarkAllRead} onDeleteNotification={handleDeleteNotification} openNotification={openNotification}>
      <Suspense fallback={<PageSkeleton page={page} />}>{renderPage()}</Suspense>
    </Layout>
  )
}
