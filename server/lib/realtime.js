import { getAllOrgConfigs, getSupabase } from './supabase.js'
import { getUserOrgIds, isSuperAdmin } from '../middleware/auth.js'
import { sendNotificationEmailIfEnabled } from './mailer.js'

const clients = new Set()
let channel = null
const orgChannels = new Map()
let orgRealtimeCallback = null
let centralRealtimeCallback = null
let centralReconnectTimer = null
const orgReconnectTimers = new Map()

export function setOrgRealtimeHandler(fn) {
  orgRealtimeCallback = fn
}

export function setCentralRealtimeHandler(fn) {
  centralRealtimeCallback = fn
}

export function addSseClient(res, user = null, filterOrgId = null) {
  const entry = { res, user, filterOrgId: filterOrgId ? String(filterOrgId) : null }
  clients.add(entry)
  return () => clients.delete(entry)
}

function shouldDeliverToClient(entry, table, meta = {}) {
  if (table === '*') return true
  const { user, filterOrgId } = entry
  if (!filterOrgId && isSuperAdmin(user)) return true

  const allowed = filterOrgId ? new Set([filterOrgId]) : getUserOrgIds(user)
  if (allowed.size === 0) return true

  if (table === 'app_settings' || table === 'notifications' || table === 'activity_logs') return true
  if (table === 'organizations' && meta.recordId && allowed.has(String(meta.recordId))) return true
  if (meta.orgId && allowed.has(String(meta.orgId))) return true
  if (Array.isArray(meta.orgIds) && meta.orgIds.some(id => id && allowed.has(String(id)))) return true

  // If event has no org metadata (e.g. generic broadcast without orgId), deliver so client stays in sync
  if (!meta.orgId && (!Array.isArray(meta.orgIds) || meta.orgIds.length === 0) && table !== 'organizations') {
    return true
  }
  return false
}

export function broadcastChange(table, eventType = 'CHANGE', meta = {}) {
  if (clients.size === 0) return
  const message = {
    table,
    eventType,
    recordId: meta.recordId || null,
    orgId: meta.orgId || null,
    orgIds: Array.isArray(meta.orgIds) ? meta.orgIds : (meta.orgId ? [meta.orgId] : []),
    updatedBy: meta.updatedBy || null,
    ts: Date.now(),
  }
  const payload = `data: ${JSON.stringify(message)}\n\n`
  for (const entry of clients) {
    if (!shouldDeliverToClient(entry, table, message)) continue
    try {
      entry.res.write(payload)
    } catch {
      clients.delete(entry)
    }
  }
}

function scheduleCentralReconnect() {
  if (centralReconnectTimer) return
  centralReconnectTimer = setTimeout(async () => {
    centralReconnectTimer = null
    const sb = getSupabase()
    if (channel && sb) {
      try { await sb.removeChannel(channel) } catch {}
    }
    channel = null
    subscribeCentralChannel()
  }, 4000)
}

function scheduleOrgReconnect(dbKey) {
  if (orgReconnectTimers.has(dbKey)) return
  const timer = setTimeout(async () => {
    orgReconnectTimers.delete(dbKey)
    const existing = orgChannels.get(dbKey)
    if (existing) {
      try { await existing.client.removeChannel(existing.ch) } catch {}
      orgChannels.delete(dbKey)
    }
    const cfg = getAllOrgConfigs().find(c => c.dbKey === dbKey)
    if (cfg?.client) subscribeOrgChannel(cfg)
  }, 4000)
  orgReconnectTimers.set(dbKey, timer)
}

function subscribeCentralChannel() {
  const sb = getSupabase()
  if (!sb || channel) return
  channel = sb
    .channel(`minilikha-db-sync-${Date.now()}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public' },
      (payload) => {
        if (!payload?.table) return
        const row = payload.new && Object.keys(payload.new).length > 0 ? payload.new : (payload.old || {})
        const orgId = row.org_id || (payload.table === 'organizations' ? row.id : null)
        const orgIds = Array.isArray(row.org_ids) ? row.org_ids : (orgId ? [orgId] : [])
        broadcastChange(payload.table, payload.eventType || 'CHANGE', {
          recordId: row.id || null,
          orgId: orgId || null,
          orgIds,
          updatedBy: row.updated_by || null,
        })
        if (['products', 'inventory_items', 'raw_materials', 'transactions', 'staff'].includes(payload.table)) {
          broadcastChange('notifications', 'INSERT', {
            orgId: orgId || null,
            updatedBy: row.updated_by || null,
          })
        }
        if (payload.table === 'notifications' && payload.eventType === 'INSERT' && payload.new) {
          sendNotificationEmailIfEnabled(payload.new).catch(err => console.warn('[realtime mailer]', err.message))
        }
        if (centralRealtimeCallback) {
          Promise.resolve(centralRealtimeCallback(payload)).catch(err => {
            console.error(`[central realtime ${payload.table}] ${err.message}`)
          })
        }
      }
    )
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        console.log('[realtime] Subscribed to Supabase postgres_changes for MiniLikha_SuperAdmin public schema')
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        console.warn(`[realtime] Central channel status ${status} — scheduling reconnect`)
        scheduleCentralReconnect()
      }
    })
}

function subscribeOrgChannel(cfg) {
  if (!cfg?.client || orgChannels.has(cfg.dbKey)) return
  const ch = cfg.client
    .channel(`minilikha-org-sync-${cfg.dbKey}-${Date.now()}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public' },
      (payload) => {
        if (orgRealtimeCallback && payload?.table) {
          console.log(`[realtime org:${cfg.dbKey}] ${payload.eventType || 'CHANGE'} ${payload.table}`)
          orgRealtimeCallback(cfg.dbKey, payload)
        }
      }
    )
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        console.log(`[realtime] Subscribed to Supabase postgres_changes for org DB: ${cfg.orgName}`)
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        console.warn(`[realtime] Org channel (${cfg.orgName}) status ${status} — scheduling reconnect`)
        scheduleOrgReconnect(cfg.dbKey)
      }
    })
  orgChannels.set(cfg.dbKey, { client: cfg.client, ch })
}

export function startSupabaseRealtime() {
  subscribeCentralChannel()
  for (const cfg of getAllOrgConfigs()) {
    subscribeOrgChannel(cfg)
  }
}

export async function restartSupabaseRealtime() {
  if (centralReconnectTimer) {
    clearTimeout(centralReconnectTimer)
    centralReconnectTimer = null
  }
  for (const timer of orgReconnectTimers.values()) clearTimeout(timer)
  orgReconnectTimers.clear()

  const sb = getSupabase()
  if (channel && sb) {
    try { await sb.removeChannel(channel) } catch {}
  }
  channel = null

  for (const { client, ch } of orgChannels.values()) {
    try { await client.removeChannel(ch) } catch {}
  }
  orgChannels.clear()

  startSupabaseRealtime()
}
