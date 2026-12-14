import pg from 'pg'
import {
  computeInventoryStatus,
  computeProductStatus,
  formatShortDate,
} from '../utils/helpers.js'
import {
  getAllOrgConfigs,
  getSupabase,
  mirrorOrgImageToStorage,
  STORAGE_BUCKET,
} from './supabase.js'
import { broadcastChange } from './realtime.js'
import { getSyncCentralPool } from './centralDb.js'

const SYNC_INTERVAL_MS = 15000
let syncTimer = null
const activeOrgSyncs = new Map()
const queuedOrgSyncs = new Map()
const realtimeDebounce = new Map()
const pgPools = new Map()
const recentPushSuppress = new Map()

function markRecentPush(orgId, tableName, extId) {
  if (!orgId || !extId) return
  recentPushSuppress.set(`${orgId}:${tableName}:${extId}`, Date.now() + 12000)
}

function isRecentlyPushed(orgId, tableName, extId) {
  const key = `${orgId}:${tableName}:${extId}`
  const until = recentPushSuppress.get(key)
  if (!until) return false
  if (Date.now() > until) {
    recentPushSuppress.delete(key)
    return false
  }
  return true
}

function getPgPool(connectionString) {
  if (!pgPools.has(connectionString)) {
    const pool = new pg.Pool({
      connectionString,
      max: 2,
      idleTimeoutMillis: 60000,
      connectionTimeoutMillis: 10000,
      ssl: { rejectUnauthorized: false },
    })
    pool.on('error', (err) => console.warn('[pg pool]', err.message))
    pgPools.set(connectionString, pool)
  }
  return pgPools.get(connectionString)
}

function makePermsForRole(role) {
  const mods = ['Products', 'Inventory', 'Transactions', 'Customers', 'Reports', 'Staff', 'Settings']
  const perms = {}
  for (const m of mods) {
    if (role === 'Super Admin') perms[m] = { view: true, edit: true, del: true }
    else if (role === 'Manager') perms[m] = { view: true, edit: m !== 'Settings', del: ['Products', 'Inventory'].includes(m) }
    else if (role === 'Inventory Clerk') perms[m] = { view: ['Products', 'Inventory', 'Reports'].includes(m), edit: ['Products', 'Inventory'].includes(m), del: false }
    else if (role === 'Cashier') perms[m] = { view: ['Products', 'Transactions', 'Customers'].includes(m), edit: ['Transactions', 'Customers'].includes(m), del: false }
    else perms[m] = { view: ['Products', 'Inventory', 'Transactions', 'Customers'].includes(m), edit: false, del: false }
  }
  return perms
}

function makeInitials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean)
  if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
  return (parts[0] || 'ST').slice(0, 2).toUpperCase()
}

function normalizeStaffRole(rawRole) {
  const r = String(rawRole || '').trim().toLowerCase()
  if (r === 'super admin' || r === 'superadmin') return 'Super Admin'
  if (r === 'admin' || r === 'manager' || r === 'org admin') return 'Manager'
  if (r.includes('inventory') || r.includes('clerk')) return 'Inventory Clerk'
  if (r.includes('cashier')) return 'Cashier'
  return 'Staff'
}

const MAX_SYNC_LOGS = 100
const recentSyncLogs = []

export function getRecentSyncLogs() {
  return [...recentSyncLogs]
}

async function writeSyncLog({ orgId = null, orgName = 'All', triggerType = 'interval', direction = 'pull', status = 'success', recordsSynced = 0, details = {}, errorMessage = '' }) {
  recentSyncLogs.unshift({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    org_id: orgId,
    org_name: orgName,
    trigger_type: triggerType,
    direction,
    status,
    records_synced: recordsSynced,
    details,
    error_message: errorMessage,
    created_at: new Date().toISOString(),
  })
  if (recentSyncLogs.length > MAX_SYNC_LOGS) {
    recentSyncLogs.length = MAX_SYNC_LOGS
  }
}

export async function ensureOrgRealtimePublications() {
  for (const cfg of getAllOrgConfigs()) {
    if (!cfg.dbUrl) continue
    const client = new pg.Client({ connectionString: cfg.dbUrl, ssl: { rejectUnauthorized: false } })
    try {
      await client.connect()
      const { rows: tbls } = await client.query(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'"
      )
      for (const { table_name } of tbls) {
        await client.query(`ALTER TABLE public."${table_name.replace(/"/g, '""')}" REPLICA IDENTITY FULL;`).catch(() => {})
        await client.query(`
          DO $$
          BEGIN
            IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
              IF NOT EXISTS (
                SELECT 1 FROM pg_publication_tables
                WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = '${table_name}'
              ) THEN
                EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.' || quote_ident('${table_name}');
              END IF;
            END IF;
          END $$;
        `).catch(() => {})
      }
    } catch (err) {
      console.warn(`[org realtime pub ${cfg.orgName}]`, err.message)
    } finally {
      await client.end().catch(() => {})
    }
  }
}

async function getCentralOrgRow(centralClient, dbKey, fallbackName) {
  const { rows } = await centralClient.query(
    'SELECT * FROM public.organizations WHERE db_key = $1 OR lower(name) = lower($2) ORDER BY created_at ASC LIMIT 1',
    [dbKey, fallbackName]
  )
  return rows[0] || null
}

async function upsertCategory(centralClient, orgRow, categoryName, extSource, extId, changedTables) {
  const name = String(categoryName || '').trim()
  if (!name) return 0
  const { rows: existing } = await centralClient.query(
    `SELECT id, name, external_id FROM public.product_categories
     WHERE org_id = $1 AND ((external_source = $2 AND external_id = $3) OR lower(name) = lower($4))
     LIMIT 1`,
    [orgRow.id, extSource, extId || null, name]
  )
  if (existing.length > 0) {
    const row = existing[0]
    if (row.name !== name || (extId && row.external_id !== extId)) {
      await centralClient.query(
        `UPDATE public.product_categories
            SET name = $1, external_source = COALESCE($2, external_source), external_id = COALESCE($3, external_id), updated_by = $4
          WHERE id = $5`,
        [name, extSource, extId || null, `${extSource}-sync`, row.id]
      )
      changedTables.add('product_categories')
      return 1
    }
    return 0
  }
  await centralClient.query(
    `INSERT INTO public.product_categories (org_id, org_name, name, external_source, external_id, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (org_name, name) DO UPDATE SET external_source = COALESCE(EXCLUDED.external_source, public.product_categories.external_source), external_id = COALESCE(EXCLUDED.external_id, public.product_categories.external_id)`,
    [orgRow.id, orgRow.name, name, extSource, extId || null, `${extSource}-sync`]
  )
  changedTables.add('product_categories')
  return 1
}

async function upsertProduct(centralClient, orgRow, item, changedTables) {
  const { rows: found } = await centralClient.query(
    `SELECT * FROM public.products
      WHERE org_id = $1
        AND ((external_source = $2 AND external_id = $3) OR lower(sku) = lower($4) OR ($3 IS NOT NULL AND lower(name) = lower($5) AND external_id IS NULL))
      LIMIT 1`,
    [orgRow.id, item.externalSource, item.externalId, item.sku, item.name]
  )

  if (found.length > 0) {
    const cur = found[0]
    const same =
      cur.sku === item.sku &&
      cur.name === item.name &&
      cur.category === item.category &&
      (cur.description || '') === (item.description || '') &&
      Number(cur.retail) === Number(item.retail) &&
      Number(cur.cost) === Number(item.cost) &&
      Number(cur.stock) === Number(item.stock) &&
      Number(cur.min_stock) === Number(item.minStock) &&
      cur.status === item.status &&
      (cur.image || '') === (item.image || '') &&
      cur.external_id === item.externalId

    if (same) return 0

    await centralClient.query(
      `UPDATE public.products
          SET sku = $1, org_id = $2, org_name = $3, name = $4, category = $5, description = $6,
              retail = $7, cost = $8, stock = $9, min_stock = $10, status = $11, image = $12,
              external_source = $13, external_id = $14, updated_by = $15
        WHERE id = $16`,
      [
        item.sku, orgRow.id, orgRow.name, item.name, item.category, item.description || '',
        Number(item.retail), Number(item.cost), Number(item.stock), Number(item.minStock),
        item.status, item.image || '', item.externalSource, item.externalId, `${item.externalSource}-sync`, cur.id,
      ]
    )
    changedTables.add('products')
    changedTables.add('inventory_items')
    changedTables.add('organizations')
    return 1
  }

  await centralClient.query(
    `INSERT INTO public.products (sku, org_id, org_name, name, category, description, retail, cost, stock, min_stock, status, image, external_source, external_id, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
     ON CONFLICT (sku) DO UPDATE SET
       org_id = EXCLUDED.org_id,
       org_name = EXCLUDED.org_name,
       name = EXCLUDED.name,
       category = EXCLUDED.category,
       description = EXCLUDED.description,
       retail = EXCLUDED.retail,
       cost = EXCLUDED.cost,
       stock = EXCLUDED.stock,
       min_stock = EXCLUDED.min_stock,
       status = EXCLUDED.status,
       image = EXCLUDED.image,
       external_source = EXCLUDED.external_source,
       external_id = EXCLUDED.external_id,
       updated_by = EXCLUDED.updated_by`,
    [
      item.sku, orgRow.id, orgRow.name, item.name, item.category, item.description || '',
      Number(item.retail), Number(item.cost), Number(item.stock), Number(item.minStock),
      item.status, item.image || '', item.externalSource, item.externalId, `${item.externalSource}-sync`,
    ]
  )
  changedTables.add('products')
  changedTables.add('inventory_items')
  changedTables.add('organizations')
  return 1
}

async function upsertInventoryOrMaterial(centralClient, tableName, orgRow, item, changedTables) {
  const isMaterial = tableName === 'raw_materials'
  const { rows: found } = await centralClient.query(
    `SELECT * FROM public.${tableName}
      WHERE org_id = $1
        AND ((external_source = $2 AND external_id = $3) OR lower(sku) = lower($4))
      LIMIT 1`,
    [orgRow.id, item.externalSource, item.externalId, item.sku]
  )

  if (found.length > 0) {
    const cur = found[0]
    const same =
      cur.sku === item.sku &&
      cur.name === item.name &&
      cur.category === item.category &&
      Number(cur.stock) === Number(item.stock) &&
      Number(cur.reorder) === Number(item.reorder) &&
      cur.unit === item.unit &&
      cur.status === item.status &&
      (!isMaterial || (cur.supplier || '') === (item.supplier || '')) &&
      (cur.image || '') === (item.image || '') &&
      cur.external_id === item.externalId

    if (same) return 0

    if (isMaterial) {
      await centralClient.query(
        `UPDATE public.raw_materials
            SET sku = $1, org_id = $2, org_name = $3, name = $4, category = $5,
                stock = $6, reorder = $7, unit = $8, supplier = $9, status = $10,
                audited = $11, image = $12, external_source = $13, external_id = $14, updated_by = $15
          WHERE id = $16`,
        [
          item.sku, orgRow.id, orgRow.name, item.name, item.category,
          Number(item.stock), Number(item.reorder), item.unit, item.supplier || '', item.status,
          item.audited || formatShortDate(), item.image || '', item.externalSource, item.externalId,
          `${item.externalSource}-sync`, cur.id,
        ]
      )
    } else {
      await centralClient.query(
        `UPDATE public.inventory_items
            SET sku = $1, org_id = $2, org_name = $3, name = $4, category = $5,
                stock = $6, reorder = $7, unit = $8, status = $9,
                audited = $10, image = $11, external_source = $12, external_id = $13, updated_by = $14
          WHERE id = $15`,
        [
          item.sku, orgRow.id, orgRow.name, item.name, item.category,
          Number(item.stock), Number(item.reorder), item.unit, item.status,
          item.audited || formatShortDate(), item.image || '', item.externalSource, item.externalId,
          `${item.externalSource}-sync`, cur.id,
        ]
      )
    }
    changedTables.add(tableName)
    return 1
  }

  if (isMaterial) {
    await centralClient.query(
      `INSERT INTO public.raw_materials (sku, org_id, org_name, name, category, stock, reorder, unit, supplier, status, audited, image, external_source, external_id, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       ON CONFLICT (sku) DO UPDATE SET
         org_id = EXCLUDED.org_id, org_name = EXCLUDED.org_name, name = EXCLUDED.name,
         category = EXCLUDED.category, stock = EXCLUDED.stock, reorder = EXCLUDED.reorder,
         unit = EXCLUDED.unit, supplier = EXCLUDED.supplier, status = EXCLUDED.status,
         image = EXCLUDED.image, external_source = EXCLUDED.external_source, external_id = EXCLUDED.external_id,
         updated_by = EXCLUDED.updated_by`,
      [
        item.sku, orgRow.id, orgRow.name, item.name, item.category,
        Number(item.stock), Number(item.reorder), item.unit, item.supplier || '', item.status,
        item.audited || formatShortDate(), item.image || '', item.externalSource, item.externalId, `${item.externalSource}-sync`,
      ]
    )
  } else {
    await centralClient.query(
      `INSERT INTO public.inventory_items (sku, org_id, org_name, name, category, stock, reorder, unit, status, audited, image, external_source, external_id, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT (sku) DO UPDATE SET
         org_id = EXCLUDED.org_id, org_name = EXCLUDED.org_name, name = EXCLUDED.name,
         category = EXCLUDED.category, stock = EXCLUDED.stock, reorder = EXCLUDED.reorder,
         unit = EXCLUDED.unit, status = EXCLUDED.status, image = EXCLUDED.image,
         external_source = EXCLUDED.external_source, external_id = EXCLUDED.external_id,
         updated_by = EXCLUDED.updated_by`,
      [
        item.sku, orgRow.id, orgRow.name, item.name, item.category,
        Number(item.stock), Number(item.reorder), item.unit, item.status,
        item.audited || formatShortDate(), item.image || '', item.externalSource, item.externalId, `${item.externalSource}-sync`,
      ]
    )
  }
  changedTables.add(tableName)
  return 1
}

async function upsertCustomer(centralClient, orgRow, cust, changedTables) {
  const email = String(cust.email || '').trim().toLowerCase()
  const { rows: found } = await centralClient.query(
    `SELECT * FROM public.customers
      WHERE (external_source = $1 AND external_id = $2)
         OR ($3 <> '' AND lower(email) = lower($3))
      LIMIT 1`,
    [cust.externalSource, cust.externalId, email]
  )

  if (found.length > 0) {
    const cur = found[0]
    const nextOrgs = Array.from(new Set([...(cur.orgs || []), orgRow.name]))
    const nextOrgIds = Array.from(new Set([...(cur.org_ids || []).map(String), String(orgRow.id)]))
    const same =
      cur.name === cust.name &&
      (cur.phone || '') === (cust.phone || '') &&
      cur.external_id === cust.externalId &&
      nextOrgs.length === (cur.orgs || []).length &&
      nextOrgIds.length === (cur.org_ids || []).length

    if (same) return 0

    await centralClient.query(
      `UPDATE public.customers
          SET name = $1, email = COALESCE(NULLIF($2, ''), email), phone = $3,
              org_id = COALESCE(org_id, $4), org_ids = $5::uuid[], orgs = $6,
              external_source = $7, external_id = $8, updated_by = $9
        WHERE id = $10`,
      [cust.name, email, cust.phone || '', orgRow.id, nextOrgIds, nextOrgs, cust.externalSource, cust.externalId, `${cust.externalSource}-sync`, cur.id]
    )
    changedTables.add('customers')
    return 1
  }

  await centralClient.query(
    `INSERT INTO public.customers (name, email, phone, org_id, org_ids, orgs, external_source, external_id, updated_by)
     VALUES ($1, $2, $3, $4, $5::uuid[], $6, $7, $8, $9)`,
    [cust.name, email, cust.phone || '', orgRow.id, [orgRow.id], [orgRow.name], cust.externalSource, cust.externalId, `${cust.externalSource}-sync`]
  )
  changedTables.add('customers')
  return 1
}

async function upsertOrgStaff(centralClient, orgRow, member, changedTables) {
  const email = String(member.email || '').trim().toLowerCase()
  if (!email) return 0
  if (member.externalId && isRecentlyPushed(orgRow.id, 'staff', member.externalId)) return 0
  const { rows: found } = await centralClient.query(
    `SELECT * FROM public.staff
      WHERE (external_source = $1 AND external_id = $2) OR lower(email) = lower($3)
      LIMIT 1`,
    [member.externalSource, member.externalId, email]
  )

  if (found.length > 0) {
    const cur = found[0]
    const nextOrgs = Array.from(new Set([...(cur.orgs || []), orgRow.name]))
    const nextOrgIds = Array.from(new Set([...(cur.org_ids || []).map(String), String(orgRow.id)]))
    const nextPhoto = member.photo || cur.photo || ''
    const same =
      cur.name === member.name &&
      (cur.phone || '') === (member.phone || '') &&
      cur.role === member.role &&
      cur.status === member.status &&
      (cur.photo || '') === nextPhoto &&
      cur.external_id === member.externalId &&
      nextOrgs.length === (cur.orgs || []).length

    if (same) return 0

    await centralClient.query(
      `UPDATE public.staff
          SET name = $1, phone = COALESCE(NULLIF($2, ''), phone), role = $3, status = $4,
              org_id = COALESCE(org_id, $5), org_ids = $6::uuid[], orgs = $7,
              photo = $8, external_source = $9, external_id = $10, updated_by = $11
        WHERE id = $12`,
      [member.name, member.phone || '', member.role, member.status, orgRow.id, nextOrgIds, nextOrgs, nextPhoto, member.externalSource, member.externalId, `${member.externalSource}-sync`, cur.id]
    )
    changedTables.add('staff')
    return 1
  }

  const { rows: codeRows } = await centralClient.query('SELECT staff_code FROM public.staff')
  const used = new Set(codeRows.map(r => r.staff_code))
  let n = 1
  while (used.has(`ML-STF-${String(n).padStart(3, '0')}`)) n += 1
  const code = `ML-STF-${String(n).padStart(3, '0')}`

  await centralClient.query(
    `INSERT INTO public.staff (staff_code, name, email, phone, address, role, org_id, org_ids, orgs, status, employment, hired, avatar, photo, perms, last_login, external_source, external_id, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::uuid[], $9, $10, 'Full-time', $11, $12, $13, $14::jsonb, $15, $16, $17, $18)`,
    [
      code, member.name, email, member.phone || '', member.address || '', member.role,
      orgRow.id, [orgRow.id], [orgRow.name], member.status || 'Active',
      member.hired || new Date().toISOString().slice(0, 10),
      makeInitials(member.name), member.photo || '', JSON.stringify(makePermsForRole(member.role)),
      member.lastLogin ? new Date(member.lastLogin).toISOString().slice(0, 10) : 'Never',
      member.externalSource, member.externalId, `${member.externalSource}-sync`,
    ]
  )
  changedTables.add('staff')
  return 1
}

async function loadCustomerLookup(centralClient) {
  const { rows } = await centralClient.query(
    'SELECT id, email, name FROM public.customers WHERE is_deleted = FALSE'
  )
  const byEmail = new Map()
  const byName = new Map()
  for (const r of rows) {
    const e = String(r.email || '').trim().toLowerCase()
    const n = String(r.name || '').trim().toLowerCase()
    if (e && !byEmail.has(e)) byEmail.set(e, r.id)
    if (n && !byName.has(n)) byName.set(n, r.id)
  }
  return { byEmail, byName }
}

function normalizePaymentMethod(value) {
  const s = String(value || '').trim().replace(/\s+/g, ' ')
  if (!s) return 'Cash'
  const lower = s.toLowerCase()
  if (lower === 'bank transfer') return 'Bank Transfer'
  if (lower === 'cash on delivery' || lower === 'cod') return 'Cash on Delivery'
  if (lower === 'gcash') return 'GCash'
  if (lower === 'maya') return 'Maya'
  if (lower === 'credit/debit card') return 'Credit/Debit Card'
  return s
}

function normalizeLogisticsStatus(value) {
  const s = String(value || '').trim().replace(/\s+/g, ' ')
  if (!s) return ''
  const lower = s.toLowerCase()
  if (lower === 'pending') return 'Pending'
  if (lower === 'cancelled' || lower === 'canceled') return 'Cancelled'
  if (lower === 'delivered') return 'Delivered'
  if (lower === 'completed') return 'Completed'
  if (lower === 'processing') return 'Processing'
  if (lower === 'shipped') return 'Shipped'
  return s
}

function isCancelledStatus(...values) {
  return values.some(v => {
    const s = String(v || '').trim().toLowerCase()
    return s.includes('cancel') || s === 'failed' || s === 'void' || s === 'refunded'
  })
}

async function upsertTransaction(centralClient, orgRow, tx, changedTables, existingRows = null, custLookup = null) {
  let resolvedCustId = null
  if (custLookup) {
    const emailKey = String(tx.customerEmail || '').trim().toLowerCase()
    const nameKey = String(tx.customerName || '').trim().toLowerCase()
    resolvedCustId = (emailKey && custLookup.byEmail.get(emailKey)) || (nameKey && custLookup.byName.get(nameKey)) || null
  } else {
    const { rows: custRow } = await centralClient.query(
      'SELECT id FROM public.customers WHERE lower(email) = lower($1) OR lower(name) = lower($2) LIMIT 1',
      [tx.customerEmail || '', tx.customerName || '']
    )
    resolvedCustId = custRow[0]?.id || null
  }
  const existing = existingRows?.get(String(tx.externalId)) || existingRows?.get(`inv:${tx.invoiceNo}`)
  const { rows: found } = existing
    ? { rows: [existing] }
    : await centralClient.query(
        `SELECT * FROM public.transactions
          WHERE org_id = $1 AND ((external_source = $2 AND external_id = $3) OR invoice_no = $4)
          LIMIT 1`,
        [orgRow.id, tx.externalSource, tx.externalId, tx.invoiceNo]
      )

  const paymentMethod = normalizePaymentMethod(tx.paymentMethod)
  const shippingMethod = String(tx.shippingMethod || '').trim()
  const trackingNumber = String(tx.trackingNumber || '').trim()
  const logisticsStatus = normalizeLogisticsStatus(tx.logisticsStatus)
  const shippingAddress = String(tx.shippingAddress || '').trim()
  const shippingFee = Math.round(Number(tx.shippingFee || 0) * 100) / 100
  const deliveryDate = tx.deliveryDate
    ? (tx.deliveryDate instanceof Date ? tx.deliveryDate.toISOString().slice(0, 10) : String(tx.deliveryDate).slice(0, 10))
    : ''
  const deliveryNotes = String(tx.deliveryNotes || '').trim()
  const discountAmount = Math.round(Number(tx.discountAmount || 0) * 100) / 100

  if (found.length > 0) {
    const cur = found[0]
    const dateOnly = value => value instanceof Date ? value.toISOString().slice(0, 10) : String(value || '').slice(0, 10)
    const same =
      cur.invoice_no === tx.invoiceNo &&
      cur.status === tx.status &&
      Number(cur.amount) === Number(tx.amount) &&
      Number(cur.subtotal || 0) === Number(tx.subtotal || 0) &&
      dateOnly(cur.tx_date) === dateOnly(tx.txDate) &&
      cur.customer_name === tx.customerName &&
      cur.product_summary === tx.productSummary &&
      cur.payment_method === paymentMethod &&
      cur.external_id === tx.externalId &&
      (!resolvedCustId || cur.customer_id === resolvedCustId) &&
      (cur.shipping_method || '') === shippingMethod &&
      (cur.tracking_number || '') === trackingNumber &&
      (cur.logistics_status || '') === logisticsStatus &&
      (cur.shipping_address || '') === shippingAddress &&
      Number(cur.shipping_fee || 0) === shippingFee &&
      (cur.delivery_date || '') === deliveryDate &&
      (cur.delivery_notes || '') === deliveryNotes &&
      Number(cur.discount_amount || 0) === discountAmount

    if (same) return 0

    await centralClient.query(
      `UPDATE public.transactions
          SET invoice_no = $1, status = $2, amount = $3, subtotal = $4, tax_amount = $5, tx_date = $6,
              customer_id = COALESCE($7, customer_id), customer_name = $8,
              product_summary = $9, items_count = $10, payment_method = $11,
              shipping_method = $12, tracking_number = $13, logistics_status = $14,
              shipping_address = $15, shipping_fee = $16, delivery_date = $17,
              delivery_notes = $18, discount_amount = $19,
              external_source = $20, external_id = $21, updated_by = $22
        WHERE id = $23`,
      [
        tx.invoiceNo, tx.status, tx.amount, tx.subtotal, tx.taxAmount, tx.txDate,
        resolvedCustId, tx.customerName,
        tx.productSummary, tx.itemsCount, paymentMethod,
        shippingMethod, trackingNumber, logisticsStatus,
        shippingAddress, shippingFee, deliveryDate,
        deliveryNotes, discountAmount,
        tx.externalSource, tx.externalId,
        `${tx.externalSource}-sync`, cur.id,
      ]
    )
    if (Array.isArray(tx.items) && tx.items.length > 0) {
      const { rows: existingItems } = await centralClient.query('SELECT COUNT(*)::int AS c FROM public.transaction_items WHERE transaction_id = $1', [cur.id])
      if ((existingItems[0]?.c || 0) === 0) {
        for (const it of tx.items) {
          const { rows: prodMatch } = await centralClient.query(
            'SELECT id FROM public.products WHERE org_id = $1 AND lower(name) = lower($2) LIMIT 1',
            [orgRow.id, it.productName || '']
          )
          await centralClient.query(
            `INSERT INTO public.transaction_items (transaction_id, product_id, product_name, division, qty, unit_price, line_total)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [cur.id, prodMatch[0]?.id || null, it.productName, orgRow.name, it.qty, it.unitPrice, it.lineTotal]
          )
        }
      }
    }
    changedTables.add('transactions')
    changedTables.add('organizations')
    return 1
  }

  const { rows: txIns } = await centralClient.query(
    `INSERT INTO public.transactions (
       invoice_no, org_id, org_name, customer_id, customer_name, product_summary, division, tx_date,
       items_count, subtotal, tax_rate, tax_amount, amount, payment_method, status,
       shipping_method, tracking_number, logistics_status, shipping_address, shipping_fee,
       delivery_date, delivery_notes, discount_amount,
       external_source, external_id, updated_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 12, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25)
     ON CONFLICT (invoice_no) DO UPDATE SET
       status = EXCLUDED.status,
       amount = EXCLUDED.amount,
       subtotal = EXCLUDED.subtotal,
       tax_amount = EXCLUDED.tax_amount,
       shipping_method = EXCLUDED.shipping_method,
       tracking_number = EXCLUDED.tracking_number,
       logistics_status = EXCLUDED.logistics_status,
       shipping_address = EXCLUDED.shipping_address,
       shipping_fee = EXCLUDED.shipping_fee,
       delivery_date = EXCLUDED.delivery_date,
       delivery_notes = EXCLUDED.delivery_notes,
       discount_amount = EXCLUDED.discount_amount,
       external_source = EXCLUDED.external_source,
       external_id = EXCLUDED.external_id
     RETURNING id`,
    [
      tx.invoiceNo, orgRow.id, orgRow.name, resolvedCustId, tx.customerName,
      tx.productSummary, orgRow.name, tx.txDate, tx.itemsCount, tx.subtotal, tx.taxAmount,
      tx.amount, paymentMethod, tx.status,
      shippingMethod, trackingNumber, logisticsStatus, shippingAddress, shippingFee,
      deliveryDate, deliveryNotes, discountAmount,
      tx.externalSource, tx.externalId, `${tx.externalSource}-sync`,
    ]
  )
  const txId = txIns[0]?.id
  if (txId && Array.isArray(tx.items) && tx.items.length > 0) {
    const { rows: existingItems } = await centralClient.query('SELECT COUNT(*)::int AS c FROM public.transaction_items WHERE transaction_id = $1', [txId])
    if ((existingItems[0]?.c || 0) === 0) {
      for (const it of tx.items) {
        const { rows: prodMatch } = await centralClient.query(
          'SELECT id FROM public.products WHERE org_id = $1 AND lower(name) = lower($2) LIMIT 1',
          [orgRow.id, it.productName || '']
        )
        await centralClient.query(
          `INSERT INTO public.transaction_items (transaction_id, product_id, product_name, division, qty, unit_price, line_total)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [txId, prodMatch[0]?.id || null, it.productName, orgRow.name, it.qty, it.unitPrice, it.lineTotal]
        )
      }
    }
  }
  changedTables.add('transactions')
  changedTables.add('organizations')
  return 1
}

async function reconcileDeletedExternalRows(centralClient, tableName, orgRow, extSource, activeExternalIds, changedTables, singleOrgScoped = true) {
  const query = singleOrgScoped
    ? `SELECT id, external_id FROM public.${tableName} WHERE org_id = $1 AND external_source = $2 AND external_id IS NOT NULL`
    : `SELECT id, external_id FROM public.${tableName} WHERE ($1::uuid = org_id OR $1::uuid = ANY(org_ids)) AND external_source = $2 AND external_id IS NOT NULL`
  const { rows } = await centralClient.query(query, [orgRow.id, extSource])
  let removed = 0
  for (const r of rows) {
    const extId = String(r.external_id)
    if (!activeExternalIds.has(extId) && !isRecentlyPushed(orgRow.id, tableName, extId)) {
      await centralClient.query(`DELETE FROM public.${tableName} WHERE id = $1`, [r.id])
      removed += 1
      changedTables.add(tableName)
    }
  }
  return removed
}

async function reconcileOrgCategories(centralClient, orgRow, activeCategoryNames, changedTables) {
  const { rows } = await centralClient.query(
    'SELECT id, name, external_id FROM public.product_categories WHERE org_id = $1',
    [orgRow.id]
  )
  let removed = 0
  for (const r of rows) {
    const nameLower = String(r.name || '').trim().toLowerCase()
    const extId = r.external_id ? String(r.external_id) : ''
    if (
      !activeCategoryNames.has(nameLower) &&
      !isRecentlyPushed(orgRow.id, 'product_categories', nameLower) &&
      (!extId || !isRecentlyPushed(orgRow.id, 'product_categories', extId))
    ) {
      await centralClient.query('DELETE FROM public.product_categories WHERE id = $1', [r.id])
      removed += 1
      changedTables.add('product_categories')
    }
  }
  return removed
}

async function recalcCustomerStats(centralClient, orgRow, changedTables) {
  const { rows: custRows } = await centralClient.query(
    'SELECT id, name, orders, total, last_order FROM public.customers WHERE $1::uuid = org_id OR $1::uuid = ANY(org_ids)',
    [orgRow.id]
  )
  const { rows: txRows } = await centralClient.query(
    `SELECT id, customer_id, customer_name, amount, tx_date
       FROM public.transactions
      WHERE status = 'Success'
        AND (customer_id IS NOT NULL OR customer_name IS NOT NULL)`
  )
  const txByCustomerId = new Map()
  const txByCustomerName = new Map()
  for (const tx of txRows) {
    if (tx.customer_id) {
      const list = txByCustomerId.get(String(tx.customer_id)) || []
      list.push(tx)
      txByCustomerId.set(String(tx.customer_id), list)
    }
    const name = String(tx.customer_name || '').trim().toLowerCase()
    if (name) {
      const list = txByCustomerName.get(name) || []
      list.push(tx)
      txByCustomerName.set(name, list)
    }
  }

  const updates = []
  for (const c of custRows) {
    const txMap = new Map()
    for (const tx of txByCustomerId.get(String(c.id)) || []) txMap.set(String(tx.id), tx)
    for (const tx of txByCustomerName.get(String(c.name || '').trim().toLowerCase()) || []) txMap.set(String(tx.id), tx)
    const rows = [...txMap.values()]
    const nextOrders = rows.length
    const nextTotal = Math.round(rows.reduce((sum, tx) => sum + Number(tx.amount || 0), 0) * 100) / 100
    const dates = rows.map(tx => tx.tx_date).filter(Boolean).sort()
    const nextLast = dates.length ? dates[dates.length - 1] : c.last_order || 'Today'
    const curTotal = Math.round(Number(c.total || 0) * 100) / 100
    if (
      Number(c.orders || 0) !== nextOrders ||
      curTotal !== nextTotal ||
      (dates.length && c.last_order !== nextLast)
    ) {
      updates.push({ id: c.id, orders: nextOrders, total: nextTotal, last_order: nextLast })
    }
  }

  if (updates.length > 0) {
    await centralClient.query(
      `UPDATE public.customers AS c
          SET orders = v.orders,
              total = v.total,
              last_order = v.last_order
         FROM jsonb_to_recordset($1::jsonb) AS v(id uuid, orders int, total numeric, last_order text)
        WHERE c.id = v.id`,
      [JSON.stringify(updates)]
    )
    changedTables.add('customers')
  }
  return updates.length
}

function getCentralStoragePrefix() {
  const raw = String(process.env.SUPABASE_URL || '').trim()
  if (!raw) return ''
  try {
    const origin = /^https?:\/\//i.test(raw) ? new URL(raw).origin : raw
    return `${origin}/storage/v1/object/public/${STORAGE_BUCKET}/`
  } catch {
    return ''
  }
}

async function loadExistingMediaMap(centralClient, tableName, orgId) {
  const { rows } = await centralClient.query(
    `SELECT external_id, sku, image, updated_at FROM public.${tableName} WHERE org_id = $1`,
    [orgId]
  )
  const map = new Map()
  for (const r of rows) {
    if (r.external_id) map.set(`ext:${r.external_id}`, r)
    if (r.sku) map.set(`sku:${String(r.sku).toLowerCase()}`, r)
  }
  return map
}

async function resolveSyncedImage(existingMap, extId, sku, rawUrl, folder, dbKey, sourceUpdatedAt = null) {
  const val = String(rawUrl || '').trim()
  if (!val) return ''
  const prefix = getCentralStoragePrefix()
  if (prefix && val.startsWith(prefix)) return val

  const existing = existingMap?.get(`ext:${extId}`) || (sku ? existingMap?.get(`sku:${String(sku).toLowerCase()}`) : null)
  if (existing?.image && prefix && String(existing.image).startsWith(prefix)) {
    const srcMs = sourceUpdatedAt ? Date.parse(String(sourceUpdatedAt)) : NaN
    const curMs = existing.updated_at ? Date.parse(String(existing.updated_at)) : NaN
    // Reuse already-mirrored image unless the source row was updated more recently than central
    if (!Number.isFinite(srcMs) || !Number.isFinite(curMs) || srcMs <= curMs) {
      return existing.image
    }
  }
  return mirrorOrgImageToStorage(val, folder, dbKey, { versionHint: sourceUpdatedAt || '' })
}

async function pullBeadOrg(centralClient, orgClient, orgRow, cfg, changedTables) {
  let count = 0
  const { rows: tbls } = await orgClient.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'")
  const has = new Set(tbls.map(t => t.table_name))
  const activeCatNames = new Set()

  if (has.has('product_categories')) {
    const { rows: cats } = await orgClient.query('SELECT * FROM public.product_categories')
    for (const c of cats) {
      const catName = String(c.name || '').trim()
      if (!catName) continue
      activeCatNames.add(catName.toLowerCase())
      count += await upsertCategory(centralClient, orgRow, catName, 'bead', `cat-${c.id}`, changedTables)
    }
  }

  if (has.has('products')) {
    const existingProdMedia = await loadExistingMediaMap(centralClient, 'products', orgRow.id)
    const { rows: prods } = await orgClient.query('SELECT * FROM public.products ORDER BY id ASC')
    const seen = new Set()
    for (const p of prods) {
      const extId = String(p.id)
      seen.add(extId)
      const stock = Number(p.stock ?? 0)
      const minStock = Number(p.min_stock ?? p.reorder_level ?? orgRow.threshold ?? 10)
      const sku = p.sku || `BC-${extId}`
      const image = await resolveSyncedImage(existingProdMedia, extId, sku, p.image || '', 'products', 'bead', p.updated_at)
      const prodCat = String(p.category || '').trim()
      if (prodCat) {
        activeCatNames.add(prodCat.toLowerCase())
        count += await upsertCategory(centralClient, orgRow, prodCat, 'bead', `name:${prodCat.toLowerCase()}`, changedTables)
      }
      count += await upsertProduct(centralClient, orgRow, {
        externalSource: 'bead',
        externalId: extId,
        sku,
        name: p.name,
        category: prodCat || 'General',
        description: p.description || '',
        retail: Number(p.retail ?? p.price ?? 0),
        cost: Number(p.cost ?? 0),
        stock,
        minStock,
        status: computeProductStatus(stock, minStock),
        image,
      }, changedTables)
    }
    count += await reconcileDeletedExternalRows(centralClient, 'products', orgRow, 'bead', seen, changedTables)
  }

  count += await reconcileOrgCategories(centralClient, orgRow, activeCatNames, changedTables)

  if (has.has('inventory_items')) {
    const { rows } = await orgClient.query('SELECT * FROM public.inventory_items')
    const seen = new Set()
    for (const r of rows) {
      const extId = String(r.id)
      seen.add(extId)
      const stock = Number(r.stock ?? 0)
      const reorder = Number(r.reorder ?? 10)
      const image = await mirrorOrgImageToStorage(r.image || '', 'inventory_items', 'bead')
      count += await upsertInventoryOrMaterial(centralClient, 'inventory_items', orgRow, {
        externalSource: 'bead',
        externalId: extId,
        sku: r.sku || `BC-INV-${extId.slice(0, 6)}`,
        name: r.name,
        category: r.category || 'General',
        stock,
        reorder,
        unit: r.unit || 'units',
        status: computeInventoryStatus(stock, reorder),
        audited: r.audited,
        image,
      }, changedTables)
    }
    count += await reconcileDeletedExternalRows(centralClient, 'inventory_items', orgRow, 'bead', seen, changedTables)
  }

  if (has.has('materials')) {
    const existingMatMedia = await loadExistingMediaMap(centralClient, 'raw_materials', orgRow.id)
    const { rows } = await orgClient.query('SELECT * FROM public.materials')
    const seen = new Set()
    for (const r of rows) {
      const extId = String(r.id)
      seen.add(extId)
      const stock = Number(r.stock ?? 0)
      const reorder = Number(r.reorder ?? 10)
      const sku = r.sku || `BC-MAT-${extId.slice(0, 6)}`
      const image = await resolveSyncedImage(existingMatMedia, extId, sku, r.image || '', 'materials', 'bead', r.updated_at)
      count += await upsertInventoryOrMaterial(centralClient, 'raw_materials', orgRow, {
        externalSource: 'bead',
        externalId: extId,
        sku,
        name: r.name,
        category: r.category || 'Beads',
        stock,
        reorder,
        unit: r.unit || 'packs',
        supplier: r.supplier || '',
        status: computeInventoryStatus(stock, reorder),
        audited: r.audited,
        image,
      }, changedTables)
    }
    count += await reconcileDeletedExternalRows(centralClient, 'raw_materials', orgRow, 'bead', seen, changedTables)
  }

  if (has.has('orders')) {
    const { rows: orders } = await orgClient.query('SELECT * FROM public.orders ORDER BY id ASC')
    const { rows: orderItems } = has.has('order_items') ? await orgClient.query('SELECT * FROM public.order_items ORDER BY id ASC') : { rows: [] }
    const beadTxStatusByInv = new Map()
    if (has.has('transactions')) {
      const { rows: beadTxs } = await orgClient.query('SELECT invoice_no, status FROM public.transactions')
      for (const bt of beadTxs) {
        if (bt.invoice_no) beadTxStatusByInv.set(String(bt.invoice_no), String(bt.status || ''))
      }
    }
    const custLookup = await loadCustomerLookup(centralClient)
    const { rows: centralBeadTxRows } = await centralClient.query(
      'SELECT * FROM public.transactions WHERE org_id = $1 AND external_source = $2',
      [orgRow.id, 'bead']
    )
    const centralBeadTxMap = new Map()
    for (const row of centralBeadTxRows) {
      if (row.external_id) centralBeadTxMap.set(String(row.external_id), row)
      if (row.invoice_no) centralBeadTxMap.set(`inv:${row.invoice_no}`, row)
    }
    const seenTx = new Set()
    for (const ord of orders) {
      const extId = `order-${ord.id}`
      seenTx.add(extId)
      const items = orderItems.filter(i => String(i.order_id) === String(ord.id))
      const pay = String(ord.payment_status || '').toLowerCase()
      const os = String(ord.order_status || '').toLowerCase()
      const beadTxStatus = beadTxStatusByInv.get(String(ord.order_number || '')) || ''
      const status = isCancelledStatus(ord.order_status, ord.payment_status, beadTxStatus) ? 'Cancelled'
        : (pay === 'paid' || ['delivered', 'completed', 'shipped'].includes(os)) ? 'Success' : 'Pending'
      const qty = items.reduce((s, i) => s + Number(i.quantity || 1), 0) || 1
      const summary = items.length > 1 ? `${items[0].product_name} (+${items.length - 1} more)` : (items[0]?.product_name || 'Order Items')
      const amount = Number(ord.total || 0)
      const shippingFee = Number(ord.shipping_fee || 0)
      const itemsSum = Math.round(items.reduce((s, i) => s + Number(i.line_total || (Number(i.quantity || 1) * Number(i.unit_price || 0))), 0) * 100) / 100
      const rawSubtotal = Number(ord.subtotal || 0)
      const subtotal = rawSubtotal > 0
        ? rawSubtotal
        : (itemsSum > 0 ? itemsSum : Math.max(0, Math.round((amount - shippingFee) * 100) / 100))
      const taxAmount = Math.max(0, Math.round((amount - subtotal - shippingFee) * 100) / 100)
      const txDate = ord.placed_at ? new Date(ord.placed_at).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10)

      count += await upsertTransaction(centralClient, orgRow, {
        externalSource: 'bead',
        externalId: extId,
        invoiceNo: ord.order_number,
        customerEmail: ord.customer_email || '',
        customerName: ord.customer_name || 'Customer',
        productSummary: summary,
        txDate,
        itemsCount: qty,
        subtotal,
        taxAmount,
        amount,
        paymentMethod: ord.payment_method || 'Cash',
        status,
        shippingMethod: ord.shipping_method || '',
        trackingNumber: ord.tracking_number || '',
        logisticsStatus: ord.order_status || '',
        shippingAddress: ord.shipping_address || ord.account_address || '',
        shippingFee: Number(ord.shipping_fee || 0),
        deliveryDate: '',
        deliveryNotes: ord.delivery_notes || '',
        discountAmount: 0,
        items: items.map(i => ({
          productName: i.product_name,
          qty: Number(i.quantity || 1),
          unitPrice: Number(i.unit_price || 0),
          lineTotal: Number(i.line_total || 0),
        })),
      }, changedTables, centralBeadTxMap, custLookup)
    }
    count += await reconcileDeletedExternalRows(centralClient, 'transactions', orgRow, 'bead', seenTx, changedTables)
  }

  count += await recalcCustomerStats(centralClient, orgRow, changedTables)
  return count
}

async function pullCrochetOrg(centralClient, orgClient, orgRow, cfg, changedTables) {
  let count = 0
  const { rows: tbls } = await orgClient.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'")
  const has = new Set(tbls.map(t => t.table_name))
  const seenProdExtIds = new Set()
  const activeCatNames = new Set()

  if (has.has('product_categories')) {
    const { rows } = await orgClient.query('SELECT * FROM public.product_categories')
    for (const c of rows) {
      const catName = String(c.name || '').trim()
      if (!catName) continue
      activeCatNames.add(catName.toLowerCase())
      count += await upsertCategory(centralClient, orgRow, catName, 'crochet', `cat-${c.id}`, changedTables)
    }
  }

  const fgStockByProdId = new Map()
  if (has.has('finished_goods')) {
    const { rows: fgRows } = await orgClient.query('SELECT product_id, variation_quantity FROM public.finished_goods')
    for (const fg of fgRows) {
      const pid = String(fg.product_id || '').trim()
      if (!pid) continue
      fgStockByProdId.set(pid, (fgStockByProdId.get(pid) || 0) + (Number(fg.variation_quantity) || 0))
    }
  }

  const existingCrochetProdMedia = (has.has('product_management') || has.has('products'))
    ? await loadExistingMediaMap(centralClient, 'products', orgRow.id)
    : null

  if (has.has('product_management')) {
    const { rows } = await orgClient.query('SELECT * FROM public.product_management ORDER BY product_id ASC')
    for (const r of rows) {
      const extId = `pm-${r.product_id}`
      seenProdExtIds.add(extId)
      const vars = Array.isArray(r.variation_details) ? r.variation_details : []
      const stock = fgStockByProdId.has(String(r.product_id))
        ? fgStockByProdId.get(String(r.product_id))
        : vars.reduce((s, v) => s + (Number(v.quantity) || 0), 0)
      const minStock = Number(r.lowstock_thereshold || orgRow.threshold || 10)
      const sku = r.product_sku || `CRP-${r.product_id}`
      const image = await resolveSyncedImage(existingCrochetProdMedia, extId, sku, r.product_image || '', 'products', 'crochet', r.updated_at || r.creation_timestamp)
      const prodCat = String(r.product_category || '').trim()
      if (prodCat) {
        activeCatNames.add(prodCat.toLowerCase())
        count += await upsertCategory(centralClient, orgRow, prodCat, 'crochet', `name:${prodCat.toLowerCase()}`, changedTables)
      }
      count += await upsertProduct(centralClient, orgRow, {
        externalSource: 'crochet',
        externalId: extId,
        sku,
        name: r.product_name,
        category: prodCat || 'General',
        description: r.product_description || '',
        retail: Number(r.product_price || 0),
        cost: 0,
        stock,
        minStock,
        status: computeProductStatus(stock, minStock),
        image,
      }, changedTables)
    }
  }

  if (has.has('products')) {
    const { rows } = await orgClient.query('SELECT * FROM public.products')
    for (const p of rows) {
      const extId = `prod-${p.id}`
      seenProdExtIds.add(extId)
      const stock = Number(p.stock ?? 0)
      const minStock = Number(p.min_stock ?? orgRow.threshold ?? 10)
      const image = await mirrorOrgImageToStorage(p.image || '', 'products', 'crochet')
      const prodCat = String(p.category || '').trim()
      if (prodCat) {
        activeCatNames.add(prodCat.toLowerCase())
        count += await upsertCategory(centralClient, orgRow, prodCat, 'crochet', `name:${prodCat.toLowerCase()}`, changedTables)
      }
      count += await upsertProduct(centralClient, orgRow, {
        externalSource: 'crochet',
        externalId: extId,
        sku: p.sku || `CR-${String(p.id).slice(0, 6)}`,
        name: p.name,
        category: prodCat || 'General',
        description: p.description || '',
        retail: Number(p.retail ?? 0),
        cost: Number(p.cost ?? 0),
        stock,
        minStock,
        status: computeProductStatus(stock, minStock),
        image,
      }, changedTables)
    }
  }
  if (has.has('product_management') || has.has('products')) {
    count += await reconcileDeletedExternalRows(centralClient, 'products', orgRow, 'crochet', seenProdExtIds, changedTables)
  }
  count += await reconcileOrgCategories(centralClient, orgRow, activeCatNames, changedTables)

  if (has.has('inventory_items')) {
    const { rows } = await orgClient.query('SELECT * FROM public.inventory_items')
    const seen = new Set()
    for (const r of rows) {
      const extId = String(r.id)
      seen.add(extId)
      const stock = Number(r.stock ?? 0)
      const reorder = Number(r.reorder ?? 10)
      const image = await mirrorOrgImageToStorage(r.image || '', 'inventory_items', 'crochet')
      count += await upsertInventoryOrMaterial(centralClient, 'inventory_items', orgRow, {
        externalSource: 'crochet',
        externalId: extId,
        sku: r.sku || `CR-INV-${extId.slice(0, 6)}`,
        name: r.name,
        category: r.category || 'General',
        stock,
        reorder,
        unit: r.unit || 'units',
        status: computeInventoryStatus(stock, reorder),
        audited: r.audited,
        image,
      }, changedTables)
    }
    count += await reconcileDeletedExternalRows(centralClient, 'inventory_items', orgRow, 'crochet', seen, changedTables)
  }

  if (has.has('materials')) {
    const { rows } = await orgClient.query('SELECT * FROM public.materials')
    const seen = new Set()
    for (const r of rows) {
      const extId = String(r.id)
      seen.add(extId)
      const stock = Number(r.stock ?? 0)
      const reorder = Number(r.reorder ?? 10)
      const image = await mirrorOrgImageToStorage(r.image || '', 'materials', 'crochet')
      count += await upsertInventoryOrMaterial(centralClient, 'raw_materials', orgRow, {
        externalSource: 'crochet',
        externalId: extId,
        sku: r.sku || `CR-MAT-${extId.slice(0, 6)}`,
        name: r.name,
        category: r.category || 'Yarn',
        stock,
        reorder,
        unit: r.unit || 'packs',
        supplier: r.supplier || '',
        status: computeInventoryStatus(stock, reorder),
        audited: r.audited,
        image,
      }, changedTables)
    }
    count += await reconcileDeletedExternalRows(centralClient, 'raw_materials', orgRow, 'crochet', seen, changedTables)
  }

  if (has.has('raw_materials')) {
    const existingCrochetMatMedia = await loadExistingMediaMap(centralClient, 'raw_materials', orgRow.id)
    const supplierById = new Map()
    if (has.has('suppliers')) {
      const { rows: supRows } = await orgClient.query('SELECT supplier_id, supplier_name FROM public.suppliers')
      for (const s of supRows) supplierById.set(String(s.supplier_id), s.supplier_name || '')
    }
    const { rows } = await orgClient.query('SELECT * FROM public.raw_materials ORDER BY id ASC')
    const seen = new Set()
    for (const r of rows) {
      const extId = `rm-${r.id}`
      seen.add(extId)
      const reorder = Number(r['re-order_level'] ?? 10)
      const sku = r.material_SKU || `CR-RM-${r.id}`
      const image = await resolveSyncedImage(existingCrochetMatMedia, extId, sku, r.material_image || '', 'materials', 'crochet', r.updated_at)
      let varStock = r.variation_quantity !== null && r.variation_quantity !== undefined ? Number(r.variation_quantity) : null
      if (varStock === null || Number.isNaN(varStock)) {
        varStock = 0
        try {
          const parsed = typeof r.material_variation === 'string' && r.material_variation.trim().startsWith('[')
            ? JSON.parse(r.material_variation)
            : (Array.isArray(r.material_variation) ? r.material_variation : [])
          if (Array.isArray(parsed)) {
            varStock = parsed.reduce((s, v) => s + (Number(v?.quantity ?? v?.qty ?? v?.stock) || 0), 0)
          }
        } catch {}
      }
      count += await upsertInventoryOrMaterial(centralClient, 'raw_materials', orgRow, {
        externalSource: 'crochet',
        externalId: extId,
        sku: r.material_SKU || `CR-RM-${r.id}`,
        name: r.material_name,
        category: r.material_category || 'Yarn',
        stock: varStock,
        reorder,
        unit: r.material_unit || 'packs',
        supplier: supplierById.get(String(r.supplier_id || '')) || '',
        status: computeInventoryStatus(varStock, reorder),
        image,
      }, changedTables)
    }
    count += await reconcileDeletedExternalRows(centralClient, 'raw_materials', orgRow, 'crochet', seen, changedTables)
  }

  if (has.has('transactions')) {
    const { rows: txs } = await orgClient.query('SELECT * FROM public.transactions ORDER BY created_at ASC')
    const hasDetails = has.has('transaction_details')
    const hasItems = has.has('transaction_items')
    const { rows: details } = hasDetails
      ? await orgClient.query('SELECT * FROM public.transaction_details ORDER BY detail_id ASC')
      : (hasItems ? await orgClient.query('SELECT * FROM public.transaction_items') : { rows: [] })

    const custById = new Map()
    if (has.has('customer_management')) {
      const { rows: cm } = await orgClient.query('SELECT customer_id, customer_name, customer_email FROM public.customer_management')
      for (const c of cm) custById.set(String(c.customer_id), c)
    }
    const pmNameById = new Map()
    if (has.has('product_management')) {
      const { rows: pm } = await orgClient.query('SELECT product_id, product_name FROM public.product_management')
      for (const p of pm) pmNameById.set(String(p.product_id), p.product_name)
    }
    const custLookup = await loadCustomerLookup(centralClient)
    const { rows: centralCrochetTxRows } = await centralClient.query(
      'SELECT * FROM public.transactions WHERE org_id = $1 AND external_source = $2',
      [orgRow.id, 'crochet']
    )
    const centralCrochetTxMap = new Map()
    for (const row of centralCrochetTxRows) {
      if (row.external_id) centralCrochetTxMap.set(String(row.external_id), row)
      if (row.invoice_no) centralCrochetTxMap.set(`inv:${row.invoice_no}`, row)
    }

    const seenTx = new Set()
    for (const t of txs) {
      const rawId = t.transaction_id ?? t.id
      if (rawId === null || rawId === undefined) continue
      const extId = String(rawId)
      seenTx.add(extId)

      const lineItems = details.filter(i => String(i.transaction_id) === extId)
      const cust = custById.get(String(t.customer_id || ''))
      const rawStatus = String(t.order_status || t.status || '').toLowerCase()
      const status = isCancelledStatus(t.order_status, t.status)
        ? 'Cancelled'
        : ['confirmed', 'completed', 'delivered', 'paid', 'success'].includes(rawStatus)
          ? 'Success'
          : 'Pending'

      const mappedItems = lineItems.map(li => {
        const baseName = li.product_name || pmNameById.get(String(li.product_id || '')) || 'Crochet Item'
        const productName = li.variation_name && !baseName.includes(li.variation_name)
          ? `${baseName} (${li.variation_name})`
          : baseName
        const qty = Number(li.quantity ?? li.qty ?? 1)
        const unitPrice = Number(li.unit_price ?? 0)
        const lineTotal = Number(li.line_total ?? Math.round(qty * unitPrice * 100) / 100)
        return { productName, qty, unitPrice, lineTotal }
      })

      const itemsCount = mappedItems.length > 0
        ? mappedItems.reduce((sum, li) => sum + li.qty, 0)
        : Number(t.items_count || 1)
      const productSummary = mappedItems.length > 1
        ? `${mappedItems[0].productName} (+${mappedItems.length - 1} more)`
        : (mappedItems[0]?.productName || t.product_summary || `Crochet Order #${extId}`)
      const amount = Number(t.total_amount ?? t.amount ?? 0)
      const shippingFee = Number(t.shipping_fee || 0)
      const discountAmount = Number(t.discount_amount || 0)
      const itemsSum = Math.round(mappedItems.reduce((sum, li) => sum + Number(li.lineTotal || 0), 0) * 100) / 100
      const rawSubtotal = Number(t.subtotal || 0)
      const subtotal = rawSubtotal > 0
        ? rawSubtotal
        : (itemsSum > 0 ? itemsSum : Math.max(0, Math.round((amount - shippingFee + discountAmount) * 100) / 100))
      const rawTax = t.vat_amount ?? t.tax_amount
      const taxAmount = rawTax !== undefined && rawTax !== null && Number(rawTax) > 0
        ? Number(rawTax)
        : Math.max(0, Math.round((amount - subtotal - shippingFee + discountAmount) * 100) / 100)
      const txDate = t.tx_date || (t.created_at ? new Date(t.created_at).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10))
      const invoiceNo = (t.txn_code && String(t.txn_code).trim()) || t.invoice_no || `CR-${extId}`

      count += await upsertTransaction(centralClient, orgRow, {
        externalSource: 'crochet',
        externalId: extId,
        invoiceNo,
        customerEmail: cust?.customer_email || '',
        customerName: cust?.customer_name || t.customer_name || 'Customer',
        productSummary,
        txDate,
        itemsCount,
        subtotal,
        taxAmount,
        amount,
        paymentMethod: t.payment_method || 'Cash',
        status,
        shippingMethod: t.courier_name || '',
        trackingNumber: t.tracking_number || '',
        logisticsStatus: t.order_status || '',
        shippingAddress: t.delivery_address || '',
        shippingFee: Number(t.shipping_fee || 0),
        deliveryDate: t.delivery_date || '',
        deliveryNotes: '',
        discountAmount: Number(t.discount_amount || 0),
        items: mappedItems,
      }, changedTables, centralCrochetTxMap, custLookup)
    }
    count += await reconcileDeletedExternalRows(centralClient, 'transactions', orgRow, 'crochet', seenTx, changedTables)
  }

  count += await recalcCustomerStats(centralClient, orgRow, changedTables)
  return count
}

async function pullClayOrg(centralClient, orgClient, orgRow, cfg, changedTables) {
  let count = 0
  const { rows: tbls } = await orgClient.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'")
  const has = new Set(tbls.map(t => t.table_name))

  const catById = new Map()
  const activeCatNames = new Set()
  if (has.has('categories')) {
    const { rows: cats } = await orgClient.query('SELECT * FROM public.categories WHERE coalesce(is_active, true) = true ORDER BY created_at ASC')
    const seenCats = new Set()
    for (const c of cats) {
      const extId = String(c.category_id)
      const catName = String(c.category_name || '').trim()
      if (!catName) continue
      seenCats.add(extId)
      catById.set(extId, catName)
      activeCatNames.add(catName.toLowerCase())
      count += await upsertCategory(centralClient, orgRow, catName, 'clay', extId, changedTables)
    }
    count += await reconcileDeletedExternalRows(centralClient, 'product_categories', orgRow, 'clay', seenCats, changedTables)
    count += await reconcileOrgCategories(centralClient, orgRow, activeCatNames, changedTables)
  }

  if (has.has('products')) {
    const existingClayProdMedia = await loadExistingMediaMap(centralClient, 'products', orgRow.id)
    const { rows: prods } = await orgClient.query('SELECT * FROM public.products ORDER BY created_at ASC')
    const seen = new Set()
    for (const p of prods) {
      const extId = String(p.product_id)
      seen.add(extId)
      const category = catById.get(String(p.category_id)) || 'General'
      const stock = p.stock_quantity !== null && p.stock_quantity !== undefined ? Number(p.stock_quantity) : (p.is_available === false ? 0 : 15)
      const minStock = Number(p.low_stock_threshold ?? orgRow.threshold ?? 5)
      const status = p.is_available === false || stock <= 0 ? 'Out of Stock' : computeProductStatus(stock, minStock)
      const sku = p.sku || `CF-${extId.replace(/-/g, '').slice(0, 6).toUpperCase()}`
      const image = await resolveSyncedImage(existingClayProdMedia, extId, sku, p.image_url || '', 'products', 'clay', p.updated_at)

      count += await upsertProduct(centralClient, orgRow, {
        externalSource: 'clay',
        externalId: extId,
        sku,
        name: p.product_name,
        category,
        description: p.description || '',
        retail: Number(p.price || 0),
        cost: 0,
        stock,
        minStock,
        status,
        image,
      }, changedTables)
    }
    count += await reconcileDeletedExternalRows(centralClient, 'products', orgRow, 'clay', seen, changedTables)
  }

  if (has.has('raw_materials')) {
    const existingClayMatMedia = await loadExistingMediaMap(centralClient, 'raw_materials', orgRow.id)
    const { rows: mats } = await orgClient.query('SELECT * FROM public.raw_materials ORDER BY created_at ASC')
    const seen = new Set()
    for (const m of mats) {
      const extId = String(m.material_id)
      seen.add(extId)
      const stock = Math.round(Number(m.quantity_available || 0))
      const reorder = Math.round(Number(m.minimum_stock_level || 5))
      const sku = `CLAY-MAT-${extId.replace(/-/g, '').slice(0, 6).toUpperCase()}`
      const image = await resolveSyncedImage(existingClayMatMedia, extId, sku, m.image_url || '', 'materials', 'clay', m.updated_at)
      count += await upsertInventoryOrMaterial(centralClient, 'raw_materials', orgRow, {
        externalSource: 'clay',
        externalId: extId,
        sku,
        name: m.material_name,
        category: m.material_category || 'Clay',
        stock,
        reorder,
        unit: m.unit_of_measure || 'pcs',
        supplier: m.supplier_name || '',
        status: computeInventoryStatus(stock, reorder),
        audited: m.updated_at ? new Date(m.updated_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : formatShortDate(),
        image,
      }, changedTables)
    }
    count += await reconcileDeletedExternalRows(centralClient, 'raw_materials', orgRow, 'clay', seen, changedTables)
  }

  if (has.has('orders')) {
    const { rows: orders } = await orgClient.query('SELECT * FROM public.orders ORDER BY created_at ASC')
    const { rows: orderItems } = has.has('order_items') ? await orgClient.query('SELECT * FROM public.order_items ORDER BY created_at ASC') : { rows: [] }
    const itemsByOrderId = new Map()
    for (const item of orderItems) {
      const key = String(item.order_id)
      const list = itemsByOrderId.get(key) || []
      list.push(item)
      itemsByOrderId.set(key, list)
    }
    const custLookup = await loadCustomerLookup(centralClient)
    const { rows: centralTxRows } = await centralClient.query(
      'SELECT * FROM public.transactions WHERE org_id = $1 AND external_source = $2',
      [orgRow.id, 'clay']
    )
    const centralTxByExtId = new Map(centralTxRows.map(row => [String(row.external_id), row]))
    const seenTx = new Set()
    for (const ord of orders) {
      const extId = String(ord.order_id)
      seenTx.add(extId)
      const items = itemsByOrderId.get(extId) || []
      const rawStatus = String(ord.status || '').trim().toLowerCase()
      const rawLogistics = String(ord.logistics_status || '').trim().toLowerCase()
      const status = isCancelledStatus(ord.logistics_status, ord.status, ord.payment_status)
        ? 'Cancelled'
        : (['delivered', 'completed', 'picked up', 'received'].includes(rawLogistics) ||
           ['delivered', 'completed', 'paid', 'success'].includes(rawStatus))
          ? 'Success'
          : 'Pending'
      const qty = items.reduce((s, i) => s + Number(i.quantity || 1), 0) || 1
      const summary = items.length > 1 ? `${items[0].product_name} (+${items.length - 1} more)` : (items[0]?.product_name || 'Order Items')
      const amount = Number(ord.total_amount || 0)
      const subtotal = Number(ord.subtotal || amount)
      const taxAmount = Math.max(0, Math.round((amount - subtotal) * 100) / 100)
      const txDate = ord.created_at ? new Date(ord.created_at).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10)

      const clayBrgy = String(ord.barangay || '').trim()
      const clayAddress = [
        ord.delivery_address,
        clayBrgy ? (/^brgy\.?/i.test(clayBrgy) ? clayBrgy : `Brgy. ${clayBrgy}`) : '',
        ord.city,
        ord.province,
        ord.postal_code,
      ].map(v => String(v || '').trim()).filter(Boolean).join(', ')
      const clayNotes = [ord.delivery_instructions, ord.courier_notes]
        .map(v => String(v || '').trim())
        .filter(Boolean)
        .join(' · ')

      count += await upsertTransaction(centralClient, orgRow, {
        externalSource: 'clay',
        externalId: extId,
        invoiceNo: ord.order_number,
        customerEmail: ord.customer_email || '',
        customerName: ord.customer_name || 'Customer',
        productSummary: summary,
        txDate,
        itemsCount: qty,
        subtotal,
        taxAmount,
        amount,
        paymentMethod: ord.payment_method || 'Cash',
        status,
        shippingMethod: ord.shipping_option || '',
        trackingNumber: ord.tracking_number || '',
        logisticsStatus: ord.logistics_status || ord.status || '',
        shippingAddress: clayAddress,
        shippingFee: Number(ord.shipping || 0),
        deliveryDate: '',
        deliveryNotes: clayNotes,
        discountAmount: Number(ord.discount || 0),
        items: items.map(i => ({
          productName: i.product_name,
          qty: Number(i.quantity || 1),
          unitPrice: Number(i.unit_price || 0),
          lineTotal: Math.round(Number(i.quantity || 1) * Number(i.unit_price || 0) * 100) / 100,
        })),
      }, changedTables, centralTxByExtId, custLookup)
    }
    count += await reconcileDeletedExternalRows(centralClient, 'transactions', orgRow, 'clay', seenTx, changedTables)
  }

  count += await recalcCustomerStats(centralClient, orgRow, changedTables)
  return count
}

async function syncOrgByDbKey(dbKey, triggerType = 'interval') {
  const cfg = getAllOrgConfigs().find(c => c.dbKey === dbKey)
  if (!cfg || !cfg.dbUrl || !process.env.SUPABASE_DB_URL) return { org: cfg?.orgName || dbKey, recordsSynced: 0 }

  if (activeOrgSyncs.has(dbKey)) {
    queuedOrgSyncs.set(dbKey, triggerType)
    return activeOrgSyncs.get(dbKey)
  }

  const work = (async () => {
    const centralPool = getSyncCentralPool(dbKey)
    const orgPool = getPgPool(cfg.dbUrl)
    const changedTables = new Set()
    let orgRow = null
    let recordsSynced = 0

    try {
      orgRow = await getCentralOrgRow(centralPool, cfg.dbKey, cfg.orgName)
      if (!orgRow) return { org: cfg.orgName, recordsSynced: 0 }

      let supplierError = null
      try {
        recordsSynced += await syncSuppliersForOrg(centralPool, orgPool, orgRow, cfg, changedTables)
      } catch (err) {
        supplierError = err
        console.warn(`[sync suppliers ${cfg.orgName}]`, err.message)
      }

      if (cfg.dbKey === 'bead') recordsSynced += await pullBeadOrg(centralPool, orgPool, orgRow, cfg, changedTables)
      else if (cfg.dbKey === 'crochet') recordsSynced += await pullCrochetOrg(centralPool, orgPool, orgRow, cfg, changedTables)
      else if (cfg.dbKey === 'clay') recordsSynced += await pullClayOrg(centralPool, orgPool, orgRow, cfg, changedTables)
      if (supplierError) throw supplierError

      for (const tbl of changedTables) {
        broadcastChange(tbl, 'SYNC', { orgId: orgRow.id, updatedBy: `${orgRow.name} Sync` })
      }

      function supplierKey(name) {
        return String(name || '')
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
      }

      async function syncSuppliersForOrg(centralPool, orgPool, orgRow, cfg, changedTables) {
        let sourceRows = []
        if (cfg.dbKey === 'crochet') {
          const { rows } = await orgPool.query('SELECT * FROM public.suppliers ORDER BY supplier_id ASC')
          sourceRows = rows.map(row => ({
            sourceId: String(row.supplier_code || row.supplier_id),
            externalId: `crochet:supplier:${row.supplier_id}`,
            name: String(row.supplier_name || '').trim(),
            contactPerson: String(row.contact_person || '').trim(),
            email: String(row.email || '').trim(),
            phone: String(row.contact_number || '').trim(),
            address: String(row.address || '').trim(),
            notes: String(row.notes || '').trim(),
            platformOrLink: String(row.website_link || row.platform_or_link || '').trim(),
            materialFocus: String(row.material_focus || '').trim(),
            paymentTerms: String(row.payment_terms || '').trim(),
            leadTimeDays: Number(row.lead_time_days ?? 0),
            isActive: row.is_active !== false,
          }))
        } else if (cfg.dbKey === 'clay') {
          const { rows } = await orgPool.query('SELECT * FROM public.suppliers ORDER BY supplier_id ASC')
          sourceRows = rows.map(row => {
            const leadTime = String(row.lead_time || '').match(/\d+/)?.[0]
            const notes = [
              row.supplier_category,
              row.company,
              row.unit_price_list,
              row.minimum_order_quantity ? `Minimum order quantity: ${row.minimum_order_quantity}` : '',
              row.lead_time ? `Lead time: ${row.lead_time}` : '',
              row.notes,
            ].filter(Boolean).join(' · ')
            return {
              sourceId: String(row.supplier_id),
              externalId: `clay:supplier:${row.supplier_id}`,
              name: String(row.supplier_name || '').trim(),
              contactPerson: String(row.contact_person || '').trim(),
              email: String(row.email || '').trim(),
              phone: String(row.contact_number || '').trim(),
              address: String(row.complete_address || '').trim(),
              notes,
              platformOrLink: '',
              materialFocus: String(row.materials_supplied || '').trim(),
              paymentTerms: String(row.payment_terms || '').trim(),
              leadTimeDays: Number(leadTime || 0),
              isActive: String(row.status || '').trim().toLowerCase() === 'active',
            }
          })
        } else {
          const sourceColumn = cfg.dbKey === 'bead' ? 'supplier' : 'supplier_name'
          const sourceTable = cfg.dbKey === 'bead' ? 'materials' : 'raw_materials'
          const { rows } = await orgPool.query(
            `SELECT DISTINCT BTRIM(${sourceColumn}) AS name
               FROM public.${sourceTable}
              WHERE COALESCE(BTRIM(${sourceColumn}), '') <> ''
              ORDER BY name ASC`
          )
          sourceRows = rows.map(row => {
            const name = String(row.name || '').trim()
            return {
              sourceId: `name:${supplierKey(name)}`,
              name,
              contactPerson: '',
              email: '',
              phone: '',
              address: '',
              notes: '',
              platformOrLink: '',
              materialFocus: '',
              paymentTerms: '',
              leadTimeDays: 0,
              isActive: true,
            }
          })
        }

        let recordsSynced = 0
        const activeExternalIds = new Set()
        for (const supplier of sourceRows) {
          if (!supplier.name) continue
          const externalId = supplier.externalId || `${cfg.dbKey}:supplier:${supplier.sourceId}`
          activeExternalIds.add(externalId)
          const { rows: found } = await centralPool.query(
            `SELECT *
               FROM public.suppliers
              WHERE org_id = $1
                AND ((external_source = $2 AND external_id = $3) OR lower(name) = lower($4))
              LIMIT 1`,
            [orgRow.id, cfg.dbKey, externalId, supplier.name]
          )

          const values = [
            supplier.name,
            supplier.contactPerson,
            supplier.email,
            supplier.phone,
            supplier.address,
            supplier.notes,
            supplier.platformOrLink,
            supplier.materialFocus,
            supplier.paymentTerms,
            supplier.leadTimeDays,
            supplier.isActive,
            supplier.sourceId,
            cfg.dbKey,
            externalId,
            `${orgRow.name} Sync`,
          ]

          if (found.length > 0) {
            const current = found[0]
            const same =
              current.name === supplier.name &&
              (current.contact_person || '') === supplier.contactPerson &&
              (current.email || '') === supplier.email &&
              (current.phone || '') === supplier.phone &&
              (current.address || '') === supplier.address &&
              (current.notes || '') === supplier.notes &&
              (current.platform_or_link || '') === supplier.platformOrLink &&
              (current.material_focus || '') === supplier.materialFocus &&
              (current.payment_terms || '') === supplier.paymentTerms &&
              Number(current.lead_time_days ?? 0) === supplier.leadTimeDays &&
              (current.is_active !== false) === supplier.isActive &&
              current.source_id === supplier.sourceId &&
              current.external_source === cfg.dbKey &&
              current.external_id === externalId &&
              current.is_deleted === false
            if (same) continue

            await centralPool.query(
              `UPDATE public.suppliers
                  SET name = $1, contact_person = $2, email = $3, phone = $4, address = $5,
                      notes = $6, platform_or_link = $7, material_focus = $8, payment_terms = $9,
                      lead_time_days = $10, is_active = $11, source_id = $12,
                      external_source = $13, external_id = $14, synced_at = NOW(),
                      is_deleted = FALSE, updated_by = $15
                WHERE id = $16`,
              [...values, current.id]
            )
          } else {
            await centralPool.query(
              `INSERT INTO public.suppliers (
                 org_id, name, contact_person, email, phone, address, notes,
                 platform_or_link, material_focus, payment_terms, lead_time_days,
                 is_active, source_id, external_source, external_id, synced_at,
                 is_deleted, updated_by
               )
               VALUES (
                 $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
                 $13, $14, $15, NOW(), FALSE, $16
               )`,
              [orgRow.id, ...values]
            )
          }
          recordsSynced += 1
          changedTables.add('suppliers')
        }

        const { rows: centralRows } = await centralPool.query(
          `SELECT id, external_id
             FROM public.suppliers
            WHERE org_id = $1
              AND external_source = $2
              AND is_deleted = FALSE`,
          [orgRow.id, cfg.dbKey]
        )
        for (const row of centralRows) {
          if (!row.external_id || activeExternalIds.has(row.external_id)) continue
          await centralPool.query(
            `UPDATE public.suppliers
                SET is_deleted = TRUE, synced_at = NOW(), updated_by = $1
              WHERE id = $2`,
            [`${orgRow.name} Sync`, row.id]
          )
          recordsSynced += 1
          changedTables.add('suppliers')
        }

        return recordsSynced
      }

      await writeSyncLog({
        orgId: orgRow.id,
        orgName: orgRow.name,
        triggerType,
        direction: 'pull',
        status: 'success',
        recordsSynced,
        details: { tablesChanged: [...changedTables] },
      })

      if (recordsSynced > 0) {
        console.log(`[sync ${orgRow.name}] (${triggerType}) synced ${recordsSynced} changes -> tables: ${[...changedTables].join(', ')}`)
      }
      return { org: orgRow.name, orgId: orgRow.id, recordsSynced, tablesChanged: [...changedTables] }
    } catch (err) {
      console.warn(`[sync ${cfg.orgName}] (${triggerType}) error:`, err.message)
      console.warn(err.stack)
      await writeSyncLog({
        orgId: orgRow?.id || null,
        orgName: orgRow?.name || cfg.orgName,
        triggerType,
        direction: 'pull',
        status: 'failed',
        recordsSynced,
        errorMessage: err.message,
      })
      return { org: cfg.orgName, error: err.message, recordsSynced }
    }
  })()

  activeOrgSyncs.set(dbKey, work)
  try {
    return await work
  } finally {
    activeOrgSyncs.delete(dbKey)
    if (queuedOrgSyncs.has(dbKey)) {
      const nextTrigger = queuedOrgSyncs.get(dbKey)
      queuedOrgSyncs.delete(dbKey)
      setTimeout(() => {
        syncOrgByDbKey(dbKey, nextTrigger).catch(err => console.warn(`[sync queued ${dbKey}]`, err.message))
      }, 150)
    }
  }
}

export async function syncAllOrganizations({ triggerType = 'interval', targetDbKey = null } = {}) {
  const configs = getAllOrgConfigs().filter(c => c.dbUrl && (!targetDbKey || c.dbKey === targetDbKey))
  return Promise.all(configs.map(cfg => syncOrgByDbKey(cfg.dbKey, triggerType)))
}

export function scheduleOrgPull(dbKey, triggerType = 'realtime') {
  clearTimeout(realtimeDebounce.get(dbKey))
  realtimeDebounce.set(dbKey, setTimeout(() => {
    syncOrgByDbKey(dbKey, triggerType)
  }, 150))
}

export function startBackgroundOrgSyncJob() {
  if (syncTimer) return
  syncTimer = setInterval(() => {
    syncAllOrganizations({ triggerType: 'interval' })
  }, SYNC_INTERVAL_MS)
  console.log(`[sync] 30s background multi-DB org sync job started`)
}

// Shared category write-back helper for orgs using public.product_categories (bead/crochet)
async function pushCategoryToOrgTable(sb, orgClient, orgRow, dbKey, action, target, extId) {
  const cleanName = String(target.name || '').trim()
  if (!cleanName) return
  if (action === 'DELETE') {
    markRecentPush(orgRow.id, 'product_categories', cleanName.toLowerCase())
    if (extId) markRecentPush(orgRow.id, 'product_categories', extId)
    const rawId = extId?.startsWith('cat-') ? extId.slice(4) : null
    if (rawId) {
      await orgClient.query('DELETE FROM public.product_categories WHERE id::text = $1 OR lower(name) = lower($2)', [rawId, cleanName])
    } else {
      await orgClient.query('DELETE FROM public.product_categories WHERE lower(name) = lower($1)', [cleanName])
    }
    return
  }
  if (action === 'INSERT') {
    markRecentPush(orgRow.id, 'product_categories', cleanName.toLowerCase())
    const { rows: existing } = await orgClient.query('SELECT id FROM public.product_categories WHERE lower(name) = lower($1) LIMIT 1', [cleanName])
    let catId = existing[0]?.id || null
    if (!catId) {
      const { rows: ins } = await orgClient.query('INSERT INTO public.product_categories (name) VALUES ($1) RETURNING id', [cleanName])
      catId = ins[0]?.id || null
    }
    if (catId) {
      markRecentPush(orgRow.id, 'product_categories', `cat-${catId}`)
      await sb.from('product_categories').update({ external_source: dbKey, external_id: `cat-${catId}` }).eq('id', target.id)
    }
  }
}

// Two-way write-back: push Super Admin edits to the matching org Supabase DB
export async function pushChangeToOrgDb({ tableName, action, row, oldRow = null }) {
  const target = row || oldRow
  if (!target) return null
  const sb = getSupabase()
  if (!sb) return null

  let orgRow = null
  if (target.external_source && ['bead', 'crochet', 'clay'].includes(target.external_source)) {
    const { data } = await sb.from('organizations').select('*').eq('db_key', target.external_source).maybeSingle()
    orgRow = data
  }
  if (!orgRow && target.org_id) {
    const { data } = await sb.from('organizations').select('*').eq('id', target.org_id).maybeSingle()
    orgRow = data
  } else if (!orgRow && target.org_name) {
    const { data } = await sb.from('organizations').select('*').ilike('name', target.org_name).maybeSingle()
    orgRow = data
  } else if (!orgRow && Array.isArray(target.org_ids) && target.org_ids.length > 0) {
    const { data } = await sb.from('organizations').select('*').eq('id', target.org_ids[0]).maybeSingle()
    orgRow = data
  }
  if (!orgRow || orgRow.name.startsWith('Verify Org')) return null
  if (String(target.sku || '').startsWith('V') && (String(target.name || '').startsWith('Verify '))) return null

  const dbKey = orgRow.db_key || 'bead'
  const cfg = getAllOrgConfigs().find(c => c.dbKey === dbKey)
  if (!cfg?.dbUrl) return null

  const orgClient = getPgPool(cfg.dbUrl)
  try {
    const { rows: tbls } = await orgClient.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'")
    const has = new Set(tbls.map(t => t.table_name))
    let extId = target.external_id || null

    if (dbKey === 'clay') {
      if (tableName === 'products' && has.has('products')) {
        if (action === 'DELETE' && extId) {
          await orgClient.query('DELETE FROM public.products WHERE product_id = $1::uuid', [extId])
        } else {
          const { rows: catRow } = await orgClient.query('SELECT category_id FROM public.categories WHERE lower(category_name) = lower($1) LIMIT 1', [row.category || 'General'])
          if (extId) {
            await orgClient.query(
              `UPDATE public.products SET product_name = $1, description = $2, price = $3, sku = $4, stock_quantity = $5, low_stock_threshold = $6, is_available = $7, image_url = $8, category_id = COALESCE($9, category_id), updated_at = NOW() WHERE product_id = $10::uuid`,
              [row.name, row.description || '', Number(row.retail || 0), row.sku, Number(row.stock || 0), Number(row.min_stock || 5), Number(row.stock || 0) > 0, row.image || '', catRow[0]?.category_id || null, extId]
            )
          } else if (action === 'INSERT') {
            const { rows: ins } = await orgClient.query(
              `INSERT INTO public.products (category_id, product_name, description, price, sku, stock_quantity, low_stock_threshold, is_available, image_url)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING product_id`,
              [catRow[0]?.category_id || null, row.name, row.description || '', Number(row.retail || 0), row.sku, Number(row.stock || 0), Number(row.min_stock || 5), Number(row.stock || 0) > 0, row.image || '']
            )
            extId = ins[0]?.product_id
            if (extId) {
              markRecentPush(orgRow.id, 'products', extId)
              await sb.from('products').update({ external_source: 'clay', external_id: extId }).eq('id', row.id)
            }
          }
        }
      } else if (tableName === 'raw_materials' && has.has('raw_materials')) {
        if (action === 'DELETE' && extId) {
          await orgClient.query('DELETE FROM public.raw_materials WHERE material_id = $1::uuid', [extId])
        } else if (extId) {
          await orgClient.query(
            `UPDATE public.raw_materials SET material_name = $1, material_category = $2, quantity_available = $3, unit_of_measure = $4, minimum_stock_level = $5, supplier_name = $6, updated_at = NOW() WHERE material_id = $7::uuid`,
            [row.name, row.category || 'Clay', Number(row.stock || 0), row.unit || 'pcs', Number(row.reorder || 5), row.supplier || null, extId]
          )
        } else if (action === 'INSERT') {
          const { rows: ins } = await orgClient.query(
            `INSERT INTO public.raw_materials (material_name, material_category, quantity_available, unit_of_measure, minimum_stock_level, supplier_name)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING material_id`,
            [row.name, row.category || 'Clay', Number(row.stock || 0), row.unit || 'pcs', Number(row.reorder || 5), row.supplier || null]
          )
          extId = ins[0]?.material_id
          if (extId) await sb.from('raw_materials').update({ external_source: 'clay', external_id: extId }).eq('id', row.id)
        }
      } else if (tableName === 'product_categories' && has.has('categories')) {
        const cleanName = String(target.name || '').trim()
        if (cleanName) markRecentPush(orgRow.id, 'product_categories', cleanName.toLowerCase())
        if (action === 'DELETE') {
          if (extId) {
            markRecentPush(orgRow.id, 'product_categories', extId)
            await orgClient.query('DELETE FROM public.categories WHERE category_id = $1::uuid', [extId])
          } else if (cleanName) {
            await orgClient.query('DELETE FROM public.categories WHERE lower(category_name) = lower($1)', [cleanName])
          }
        } else if (action === 'INSERT' && cleanName) {
          const { rows: existingCat } = await orgClient.query(
            'SELECT category_id FROM public.categories WHERE lower(category_name) = lower($1) LIMIT 1',
            [cleanName]
          )
          let cid = existingCat[0]?.category_id || null
          if (cid) {
            await orgClient.query('UPDATE public.categories SET is_active = true WHERE category_id = $1::uuid', [cid])
          } else {
            const { rows: ins } = await orgClient.query(
              'INSERT INTO public.categories (category_name, is_active) VALUES ($1, true) RETURNING category_id',
              [cleanName]
            )
            cid = ins[0]?.category_id || null
          }
          if (cid) {
            markRecentPush(orgRow.id, 'product_categories', String(cid))
            await sb.from('product_categories').update({ external_source: 'clay', external_id: String(cid) }).eq('id', target.id)
          }
        }
      } else if (tableName === 'transactions' && has.has('orders') && extId) {
        if (action === 'DELETE') {
          await orgClient.query('DELETE FROM public.orders WHERE order_id = $1::uuid', [extId])
        } else {
          const clayStatus = row.status === 'Success' ? 'Delivered' : row.status === 'Cancelled' ? 'Cancelled' : 'Pending'
          const clayLogistics = row.status === 'Success' ? 'Delivered' : row.status === 'Cancelled' ? 'Cancelled' : 'Order Placed'
          await orgClient.query(
            'UPDATE public.orders SET status = $1, logistics_status = $2, updated_at = NOW() WHERE order_id = $3::uuid',
            [clayStatus, clayLogistics, extId]
          )
        }
      } else if (tableName === 'staff' && has.has('profiles') && extId) {
        markRecentPush(orgRow.id, 'staff', extId)
        if (action === 'DELETE') {
          await orgClient.query('DELETE FROM public.profiles WHERE id = $1::uuid', [extId])
        } else if (action === 'UPDATE') {
          const mappedRole = ['Super Admin', 'Manager'].includes(row.role) ? 'admin' : String(row.role || 'staff').toLowerCase()
          await orgClient.query(
            'UPDATE public.profiles SET full_name = $1, email = $2, phone_number = $3, role = $4 WHERE id = $5::uuid',
            [row.name, row.email || '', row.phone || '', mappedRole, extId]
          )
        }
      }
    } else if (dbKey === 'bead') {
      if (tableName === 'products' && has.has('products')) {
        if (action === 'DELETE' && extId) {
          await orgClient.query('DELETE FROM public.products WHERE id = $1', [extId])
        } else if (extId) {
          await orgClient.query(
            `UPDATE public.products SET sku = $1, name = $2, category = $3, description = $4, price = $5, retail = $5, cost = $6, stock = $7, reorder_level = $8, min_stock = $8, status = $9, image = $10, updated_at = NOW() WHERE id = $11`,
            [row.sku, row.name, row.category, row.description || '', Number(row.retail || 0), Number(row.cost || 0), Number(row.stock || 0), Number(row.min_stock || 10), row.status, row.image || '', extId]
          )
        } else if (action === 'INSERT') {
          const { rows: ins } = await orgClient.query(
            `INSERT INTO public.products (sku, org_name, name, category, description, price, retail, cost, stock, reorder_level, min_stock, status, image)
             VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8, $9, $9, $10, $11) RETURNING id`,
            [row.sku, orgRow.name, row.name, row.category, row.description || '', Number(row.retail || 0), Number(row.cost || 0), Number(row.stock || 0), Number(row.min_stock || 10), row.status, row.image || '']
          )
          extId = ins[0]?.id ? String(ins[0].id) : null
          if (extId) {
            markRecentPush(orgRow.id, 'products', extId)
            await sb.from('products').update({ external_source: 'bead', external_id: extId }).eq('id', row.id)
          }
        }
      } else if ((tableName === 'inventory_items' || tableName === 'raw_materials') && (has.has(tableName) || (tableName === 'raw_materials' && has.has('materials')))) {
        const orgTable = tableName === 'raw_materials' && !has.has('raw_materials') && has.has('materials') ? 'materials' : tableName
        if (action === 'DELETE' && extId) {
          await orgClient.query(`DELETE FROM public.${orgTable} WHERE id = $1::uuid`, [extId])
        } else if (action === 'INSERT') {
          await orgClient.query(
            `INSERT INTO public.${orgTable} (id, sku, org_name, name, category, stock, reorder, unit, status, audited, image)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT (sku) DO UPDATE SET stock = EXCLUDED.stock, name = EXCLUDED.name`,
            [row.id, row.sku, orgRow.name, row.name, row.category, row.stock, row.reorder, row.unit, row.status, row.audited || '', row.image || '']
          )
          await sb.from(tableName).update({ external_source: 'bead', external_id: String(row.id) }).eq('id', row.id)
        } else if (extId) {
          await orgClient.query(`UPDATE public.${orgTable} SET name = $1, category = $2, stock = $3, reorder = $4, status = $5, image = $6 WHERE id = $7::uuid`, [row.name, row.category, row.stock, row.reorder, row.status, row.image || '', extId])
        }
      } else if (tableName === 'product_categories' && has.has('product_categories')) {
        await pushCategoryToOrgTable(sb, orgClient, orgRow, 'bead', action, target, extId)
      } else if (tableName === 'transactions' && has.has('orders') && extId?.startsWith('order-')) {
        const orderId = extId.slice(6)
        if (action === 'DELETE') {
          await orgClient.query('DELETE FROM public.orders WHERE id = $1', [orderId])
        } else {
          const orderStatus = row.status === 'Success' ? 'completed' : row.status === 'Cancelled' ? 'cancelled' : 'pending'
          await orgClient.query('UPDATE public.orders SET order_status = $1, updated_at = NOW() WHERE id = $2', [orderStatus, orderId])
        }
      } else if (tableName === 'staff' && (has.has('staff') || has.has('users')) && extId) {
        const staffTable = has.has('staff') ? 'staff' : 'users'
        const userId = extId.startsWith('user-') ? extId.slice(5) : extId
        markRecentPush(orgRow.id, 'staff', extId)
        if (action === 'DELETE') {
          await orgClient.query(`DELETE FROM public.${staffTable} WHERE id::text = $1`, [userId])
        } else if (action === 'UPDATE') {
          const mappedRole = ['Super Admin', 'Manager'].includes(row.role) ? 'admin' : String(row.role || 'staff').toLowerCase()
          await orgClient.query(
            `UPDATE public.${staffTable} SET name = $1, email = $2, phone = $3, role = $4, status = $5, avatar = $6 WHERE id::text = $7`,
            [row.name, row.email || '', row.phone || '', mappedRole, row.status || 'Active', row.photo || '', userId]
          )
        }
      }
    } else if (dbKey === 'crochet') {
      if (tableName === 'products' && has.has('product_management') && extId?.startsWith('pm-')) {
        const pmId = extId.slice(3)
        if (action === 'DELETE') {
          await orgClient.query('DELETE FROM public.product_management WHERE product_id = $1', [pmId])
        } else {
          await orgClient.query(
            `UPDATE public.product_management SET product_name = $1, product_category = $2, product_description = $3, product_price = $4, lowstock_thereshold = $5, product_image = $6 WHERE product_id = $7`,
            [row.name, row.category, row.description || '', Number(row.retail || 0), Number(row.min_stock || 10), row.image || '', pmId]
          )
        }
      } else if (tableName === 'products' && has.has('products')) {
        if (action === 'DELETE' && extId?.startsWith('prod-')) {
          await orgClient.query('DELETE FROM public.products WHERE id = $1::uuid', [extId.slice(5)])
        } else if (action === 'INSERT') {
          await orgClient.query(
            `INSERT INTO public.products (id, sku, org_name, name, category, description, retail, cost, stock, min_stock, status, image)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT (sku) DO UPDATE SET name = EXCLUDED.name, retail = EXCLUDED.retail, stock = EXCLUDED.stock`,
            [row.id, row.sku, orgRow.name, row.name, row.category, row.description || '', row.retail, row.cost, row.stock, row.min_stock, row.status, row.image || '']
          )
          markRecentPush(orgRow.id, 'products', `prod-${row.id}`)
          await sb.from('products').update({ external_source: 'crochet', external_id: `prod-${row.id}` }).eq('id', row.id)
        } else if (extId?.startsWith('prod-')) {
          await orgClient.query(
            `UPDATE public.products SET name = $1, category = $2, description = $3, retail = $4, cost = $5, stock = $6, min_stock = $7, status = $8, image = $9 WHERE id = $10::uuid`,
            [row.name, row.category, row.description || '', row.retail, row.cost, row.stock, row.min_stock, row.status, row.image || '', extId.slice(5)]
          )
        }
      } else if ((tableName === 'inventory_items' || tableName === 'raw_materials') && (has.has(tableName) || (tableName === 'raw_materials' && has.has('materials')))) {
        const orgTable = tableName === 'raw_materials' && !has.has('raw_materials') && has.has('materials') ? 'materials' : tableName
        if (orgTable === 'raw_materials') {
          const { rows: rmCols } = await orgClient.query("SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'raw_materials'")
          const isCrochetRm = rmCols.some(c => c.column_name === 'material_name')
          if (isCrochetRm) {
            const rawRmId = extId?.startsWith('rm-') ? extId.slice(3) : extId
            if (action === 'DELETE' && rawRmId) {
              markRecentPush(orgRow.id, 'raw_materials', extId)
              await orgClient.query('DELETE FROM public.raw_materials WHERE id::text = $1', [rawRmId])
            } else if (action === 'INSERT') {
              const { rows: ins } = await orgClient.query(
                `INSERT INTO public.raw_materials ("material_SKU", material_name, material_category, "re-order_level", status, material_image)
                 VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
                [row.sku, row.name, row.category || 'Yarn', Number(row.reorder ?? 10), row.status || 'Sufficient', row.image || '']
              )
              const insId = ins[0]?.id
              if (insId != null) {
                markRecentPush(orgRow.id, 'raw_materials', `rm-${insId}`)
                await sb.from('raw_materials').update({ external_source: 'crochet', external_id: `rm-${insId}` }).eq('id', row.id)
              }
            } else if (rawRmId) {
              markRecentPush(orgRow.id, 'raw_materials', extId)
              await orgClient.query(
                `UPDATE public.raw_materials SET "material_SKU" = $1, material_name = $2, material_category = $3, "re-order_level" = $4, status = $5, material_image = $6 WHERE id::text = $7`,
                [row.sku, row.name, row.category || 'Yarn', Number(row.reorder ?? 10), row.status || 'Sufficient', row.image || '', rawRmId]
              )
            }
          } else {
            if (action === 'DELETE' && extId) {
              await orgClient.query('DELETE FROM public.raw_materials WHERE id = $1::uuid', [extId])
            } else if (action === 'INSERT') {
              await orgClient.query(
                `INSERT INTO public.raw_materials (id, sku, org_name, name, category, stock, reorder, unit, status, audited, image)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT (sku) DO UPDATE SET stock = EXCLUDED.stock, name = EXCLUDED.name`,
                [row.id, row.sku, orgRow.name, row.name, row.category, row.stock, row.reorder, row.unit, row.status, row.audited || '', row.image || '']
              )
              await sb.from('raw_materials').update({ external_source: 'crochet', external_id: String(row.id) }).eq('id', row.id)
            } else if (extId) {
              await orgClient.query('UPDATE public.raw_materials SET name = $1, category = $2, stock = $3, reorder = $4, status = $5, image = $6 WHERE id = $7::uuid', [row.name, row.category, row.stock, row.reorder, row.status, row.image || '', extId])
            }
          }
        } else {
          if (action === 'DELETE' && extId) {
            await orgClient.query(`DELETE FROM public.${orgTable} WHERE id = $1::uuid`, [extId])
          } else if (action === 'INSERT') {
            await orgClient.query(
              `INSERT INTO public.${orgTable} (id, sku, org_name, name, category, stock, reorder, unit, status, audited, image)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT (sku) DO UPDATE SET stock = EXCLUDED.stock, name = EXCLUDED.name`,
              [row.id, row.sku, orgRow.name, row.name, row.category, row.stock, row.reorder, row.unit, row.status, row.audited || '', row.image || '']
            )
            await sb.from(tableName).update({ external_source: 'crochet', external_id: String(row.id) }).eq('id', row.id)
          } else if (extId) {
            await orgClient.query(`UPDATE public.${orgTable} SET name = $1, category = $2, stock = $3, reorder = $4, status = $5, image = $6 WHERE id = $7::uuid`, [row.name, row.category, row.stock, row.reorder, row.status, row.image || '', extId])
          }
        }
      } else if (tableName === 'product_categories' && has.has('product_categories')) {
        await pushCategoryToOrgTable(sb, orgClient, orgRow, 'crochet', action, target, extId)
      }
    }

    await writeSyncLog({
      orgId: orgRow.id,
      orgName: orgRow.name,
      triggerType: 'writeback',
      direction: 'push',
      status: 'success',
      recordsSynced: 1,
      details: { table: tableName, action, recordId: target.id },
    })
    return true
  } catch (err) {
    console.warn(`[writeback ${orgRow.name} ${tableName}]`, err.message)
    await writeSyncLog({
      orgId: orgRow.id,
      orgName: orgRow.name,
      triggerType: 'writeback',
      direction: 'push',
      status: 'failed',
      recordsSynced: 0,
      details: { table: tableName, action, recordId: target.id },
      errorMessage: err.message,
    })
    return false
  }
}

function resolveOrgImageUrl(rawUrl, assetBaseUrl = '') {
  const s = String(rawUrl || '').trim()
  if (!s) return ''
  if (/^https?:\/\//i.test(s) || s.startsWith('data:')) return s
  if (s.startsWith('/') && assetBaseUrl) return `${assetBaseUrl.replace(/\/+$/, '')}${s}`
  return s
}

// Fetch live organization-specific fields and variations for a product from its source org DB
export async function fetchOrgProductDetails(productRow) {
  if (!productRow) return null
  let dbKey = ['bead', 'crochet', 'clay'].includes(productRow.external_source)
    ? productRow.external_source
    : null

  if (!dbKey) {
    const sb = getSupabase()
    if (sb && productRow.org_id) {
      const { data } = await sb.from('organizations').select('db_key').eq('id', productRow.org_id).maybeSingle()
      dbKey = data?.db_key || null
    } else if (sb && productRow.org_name) {
      const { data } = await sb.from('organizations').select('db_key').ilike('name', productRow.org_name).maybeSingle()
      dbKey = data?.db_key || null
    }
  }

  if (!dbKey) return null
  const cfg = getAllOrgConfigs().find(c => c.dbKey === dbKey)
  if (!cfg?.dbUrl) return null

  const extId = productRow.external_id ? String(productRow.external_id).trim() : ''
  const sku = String(productRow.sku || '').trim()
  const name = String(productRow.name || '').trim()
  const orgClient = getPgPool(cfg.dbUrl)

  try {
    if (dbKey === 'bead') {
      let row = null
      if (extId) {
        const { rows } = await orgClient.query('SELECT * FROM public.products WHERE id::text = $1 LIMIT 1', [extId])
        row = rows[0] || null
      }
      if (!row && (sku || name)) {
        const { rows } = await orgClient.query(
          `SELECT * FROM public.products
           WHERE ($1 <> '' AND lower(coalesce(sku, '')) = lower($1))
              OR ($2 <> '' AND lower(coalesce(name, '')) = lower($2))
           LIMIT 1`,
          [sku, name]
        )
        row = rows[0] || null
      }
      if (!row) return null

      const fields = [
        { label: 'Catalog Status', value: row.status || 'Active' },
        ...(row.badge ? [{ label: 'Badge', value: row.badge }] : []),
        { label: 'Retail Price', value: Number(row.retail ?? row.price ?? 0), format: 'peso' },
        { label: 'Cost', value: Number(row.cost ?? 0), format: 'peso' },
        { label: 'Reorder Level', value: `${Number(row.min_stock ?? row.reorder_level ?? 0)} units` },
        ...(row.created_at ? [{ label: 'Created', value: row.created_at, format: 'date' }] : []),
        ...(row.updated_at ? [{ label: 'Last Updated', value: row.updated_at, format: 'date' }] : []),
      ]
      return {
        source: 'bead',
        sourceName: 'Bead Charms',
        description: row.description || '',
        fields,
        variations: [],
      }
    }

    if (dbKey === 'crochet') {
      let row = null
      if (extId) {
        const { rows } = await orgClient.query(
          'SELECT * FROM public.product_management WHERE product_id::text = $1 LIMIT 1',
          [extId]
        )
        row = rows[0] || null
      }
      if (!row && (sku || name)) {
        const { rows } = await orgClient.query(
          `SELECT * FROM public.product_management
           WHERE ($1 <> '' AND lower(coalesce(product_sku, '')) = lower($1))
              OR ($2 <> '' AND lower(coalesce(product_name, '')) = lower($2))
           LIMIT 1`,
          [sku, name]
        )
        row = rows[0] || null
      }
      if (!row) return null

      const { rows: fgRows } = await orgClient.query(
        'SELECT * FROM public.finished_goods WHERE product_id::text = $1 ORDER BY id ASC',
        [String(row.product_id)]
      )

      const fields = [
        { label: 'Catalog Status', value: row.product_status || 'Active' },
        { label: 'Customizable', value: row.customizable ? 'Yes' : 'No' },
        { label: 'Low Stock Threshold', value: `${Number(row.lowstock_thereshold ?? 3)} units` },
        ...(row.product_variations ? [{ label: 'Listed Variations', value: row.product_variations }] : []),
      ]
      const parentImg = resolveOrgImageUrl(row.product_image, cfg.assetBaseUrl)
      const isCustomizable = Boolean(row.customizable)
      const variations = (fgRows || []).map(v => ({
        id: String(v.id),
        name: v.variation_name || 'Standard',
        quantity: Number(v.variation_quantity ?? 0),
        image: resolveOrgImageUrl(v.variation_image, cfg.assetBaseUrl) || parentImg,
        customizable: isCustomizable,
      }))
      return {
        source: 'crochet',
        sourceName: 'Crochet Products',
        customizable: isCustomizable,
        description: row.product_description || '',
        fields,
        variations,
      }
    }

    if (dbKey === 'clay') {
      let row = null
      if (extId) {
        const { rows } = await orgClient.query(
          `SELECT p.*, c.category_name
           FROM public.products p
           LEFT JOIN public.categories c ON c.category_id = p.category_id
           WHERE p.product_id::text = $1
           LIMIT 1`,
          [extId]
        )
        row = rows[0] || null
      }
      if (!row && (sku || name)) {
        const { rows } = await orgClient.query(
          `SELECT p.*, c.category_name
           FROM public.products p
           LEFT JOIN public.categories c ON c.category_id = p.category_id
           WHERE ($1 <> '' AND lower(coalesce(p.sku, '')) = lower($1))
              OR ($2 <> '' AND lower(coalesce(p.product_name, '')) = lower($2))
           LIMIT 1`,
          [sku, name]
        )
        row = rows[0] || null
      }
      if (!row) return null

      const fields = [
        { label: 'Availability', value: row.is_available === false ? 'Unavailable' : 'Available' },
        ...(row.category_name ? [{ label: 'Source Category', value: row.category_name }] : []),
        { label: 'Low Stock Threshold', value: `${Number(row.low_stock_threshold ?? 5)} units` },
        ...(row.created_at ? [{ label: 'Created', value: row.created_at, format: 'date' }] : []),
        ...(row.updated_at ? [{ label: 'Last Updated', value: row.updated_at, format: 'date' }] : []),
      ]
      return {
        source: 'clay',
        sourceName: 'Clay Figurines',
        description: row.description || '',
        fields,
        variations: [],
      }
    }

    return null
  } catch (err) {
    console.warn(`[fetchOrgProductDetails ${dbKey}]`, err.message)
    return null
  }
}
