import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import pg from 'pg'
import bcrypt from 'bcryptjs'
import { ensureSupabase, getSupabase, STORAGE_BUCKET } from './supabase.js'
import { encryptSecurityAnswer } from './securityCrypto.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '../..')

const REQUIRED_TABLES = [
  'organizations',
  'product_categories',
  'products',
  'inventory_items',
  'raw_materials',
  'customers',
  'transactions',
  'transaction_items',
  'staff',
  'suppliers',
]

const REQUIRED_COLUMNS = {
  organizations: ['products', 'orders', 'stock', 'db_key', 'updated_by'],
  product_categories: ['org_id', 'updated_by', 'updated_at', 'external_source', 'external_id'],
  products: ['org_id', 'updated_by', 'external_source', 'external_id'],
  inventory_items: ['org_id', 'updated_by', 'external_source', 'external_id'],
  raw_materials: ['org_id', 'updated_by', 'external_source', 'external_id'],
  transactions: [
    'org_id', 'updated_by', 'external_source', 'external_id',
    'shipping_method', 'tracking_number', 'logistics_status',
    'shipping_address', 'shipping_fee', 'delivery_date', 'delivery_notes', 'discount_amount',
  ],
  customers: ['org_id', 'org_ids', 'updated_by', 'external_source', 'external_id'],
  staff: ['org_id', 'org_ids', 'updated_by', 'external_source', 'external_id'],
  suppliers: ['org_id', 'source_id', 'external_source', 'external_id', 'synced_at', 'is_deleted'],
}

const REQUIRED_INTERNAL_TABLES = [
  'admin_users',
  'notifications',
  'app_settings',
  'activity_logs',
]

const REQUIRED_INTERNAL_COLUMNS = {
  notifications: ['ref_type', 'ref_id', 'ref_tab'],
}

const DEFAULT_SECURITY_QUESTIONS = [
  { key: 'created', question: 'When was MiniLikha created?', answer: 'January 12, 2020', order: 1 },
  { key: 'admin-last-name', question: 'What is the last name of the MiniLikha Super Admin?', answer: 'Yasay', order: 2 },
  { key: 'head-office', question: 'In which city is the MiniLikha head office located?', answer: 'Makati City', order: 3 },
  { key: 'first-organization', question: 'What was MiniLikha’s first organization?', answer: 'Bead Charms', order: 4 },
  { key: 'invoice-prefix', question: 'What invoice prefix does MiniLikha use?', answer: 'ML-INV-', order: 5 },
]

function normalizeAnswer(ans) {
  return String(ans).trim().toLowerCase().replace(/\s+/g, ' ')
}

function sha256(content) {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

async function ensureMigrationsTable(client) {
  await client.query(`
    CREATE SCHEMA IF NOT EXISTS minilikha_internal;
    CREATE TABLE IF NOT EXISTS minilikha_internal._schema_migrations (
      file_name TEXT PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    DO $$
    BEGIN
      IF to_regclass('public._schema_migrations') IS NOT NULL THEN
        INSERT INTO minilikha_internal._schema_migrations (file_name, checksum, applied_at)
        SELECT file_name, checksum, applied_at
        FROM public._schema_migrations
        ON CONFLICT (file_name) DO NOTHING;
      END IF;
    END $$;
  `)
}

async function getPendingSqlChanges(client) {
  await ensureMigrationsTable(client)
  const { rows: appliedRows } = await client.query('SELECT file_name, checksum FROM minilikha_internal._schema_migrations')
  const applied = new Map(appliedRows.map(r => [r.file_name, r.checksum]))

  const migDir = path.resolve(rootDir, 'supabase/migrations')
  const files = (await fs.readdir(migDir)).filter(f => f.endsWith('.sql')).sort()
  const changed = []
  for (const file of files) {
    const sql = await fs.readFile(path.join(migDir, file), 'utf8')
    const sum = sha256(sql)
    if (applied.get(file) !== sum) {
      changed.push({ file, sum, sql, fullPath: path.join(migDir, file) })
    }
  }

  const seedPath = path.resolve(rootDir, 'supabase/seed.sql')
  const seedSql = await fs.readFile(seedPath, 'utf8')
  const seedSum = sha256(seedSql)
  const seedPrev = applied.get('seed.sql')
  const seedChanged = Boolean(seedPrev && seedPrev !== seedSum)

  return { changed, seedSql, seedSum, seedPrev, seedChanged }
}

export async function runMigrationsAndSeed({ forceAll = false } = {}) {
  const dbUrl = process.env.SUPABASE_DB_URL
  if (!dbUrl) {
    throw new Error('SUPABASE_DB_URL is required to run migrations automatically.')
  }

  const client = new pg.Client({
    connectionString: dbUrl,
    ssl: { rejectUnauthorized: false },
  })
  try {
    await client.connect()
    const { rows: appliedRows } = await (async () => {
      await ensureMigrationsTable(client)
      return client.query('SELECT file_name, checksum FROM minilikha_internal._schema_migrations')
    })()
    const applied = new Map(appliedRows.map(r => [r.file_name, r.checksum]))

    const migDir = path.resolve(rootDir, 'supabase/migrations')
    const files = (await fs.readdir(migDir)).filter(f => f.endsWith('.sql')).sort()
    for (const file of files) {
      const sql = await fs.readFile(path.join(migDir, file), 'utf8')
      const sum = sha256(sql)
      if (forceAll || applied.get(file) !== sum) {
        await client.query(sql)
        await client.query(
          `INSERT INTO minilikha_internal._schema_migrations (file_name, checksum, applied_at)
           VALUES ($1, $2, NOW())
           ON CONFLICT (file_name) DO UPDATE SET checksum = EXCLUDED.checksum, applied_at = NOW()`,
          [file, sum]
        )
        console.log(`  [AUTO-SYNC] Applied migration: ${file}`)
      }
    }

    const seedSql = await fs.readFile(path.resolve(rootDir, 'supabase/seed.sql'), 'utf8')
    const seedSum = sha256(seedSql)
    const { rows: orgCountRows } = await client.query('SELECT COUNT(*)::int AS c FROM public.organizations')
    const orgCount = orgCountRows[0]?.c || 0
    const seedPrev = applied.get('seed.sql')

    if (orgCount === 0 || (seedPrev && seedPrev !== seedSum)) {
      await client.query(seedSql)
      await client.query(
        `INSERT INTO minilikha_internal._schema_migrations (file_name, checksum, applied_at)
         VALUES ('seed.sql', $1, NOW())
         ON CONFLICT (file_name) DO UPDATE SET checksum = EXCLUDED.checksum, applied_at = NOW()`,
        [seedSum]
      )
      console.log('  [AUTO-SYNC] Applied seed.sql')
    } else if (!seedPrev) {
      await client.query(
        `INSERT INTO minilikha_internal._schema_migrations (file_name, checksum, applied_at)
         VALUES ('seed.sql', $1, NOW())
         ON CONFLICT (file_name) DO NOTHING`,
        [seedSum]
      )
    }

    const adminEmail = (process.env.ADMIN_DEFAULT_EMAIL || 'admin@minilikha.com').trim().toLowerCase()
    const adminPassword = process.env.ADMIN_DEFAULT_PASSWORD
    if (adminPassword && adminPassword !== 'change-this-admin-password') {
      const { rows } = await client.query('SELECT COUNT(*)::int AS c FROM minilikha_internal.admin_users')
      if ((rows[0]?.c || 0) === 0) {
        const hash = await bcrypt.hash(adminPassword, 10)
        await client.query(
          'INSERT INTO minilikha_internal.admin_users (first_name, last_name, email, phone, password_hash, role) VALUES ($1, $2, $3, $4, $5, $6)',
          ['', '', adminEmail, '', hash, 'Super Admin']
        )
      }
    }

    const defaultQuestionsPayload = DEFAULT_SECURITY_QUESTIONS.map(q => ({
      id: q.key,
      question: q.question,
      answer_encrypted: encryptSecurityAnswer(q.answer),
      sort_order: q.order,
    }))
    await client.query(
      `UPDATE minilikha_internal.admin_users
       SET security_questions = $1::jsonb
       WHERE jsonb_array_length(COALESCE(security_questions, '[]'::jsonb)) = 0`,
      [JSON.stringify(defaultQuestionsPayload)]
    )

    await importLegacyOrgDataIfEmpty(client)
    await syncAdminsAndOrgStaff(client)
  } finally {
    await client.end().catch(() => {})
  }
}

const STAFF_MODULES = ['Products', 'Inventory', 'Transactions', 'Customers', 'Reports', 'Staff', 'Settings']

function buildPermsForRole(role) {
  const perms = {}
  for (const m of STAFF_MODULES) {
    if (role === 'Super Admin') {
      perms[m] = { view: true, edit: true, del: true }
    } else if (role === 'Manager') {
      perms[m] = { view: true, edit: m !== 'Settings', del: ['Products', 'Inventory'].includes(m) }
    } else if (role === 'Inventory Clerk') {
      perms[m] = { view: ['Products', 'Inventory', 'Reports'].includes(m), edit: ['Products', 'Inventory'].includes(m), del: false }
    } else if (role === 'Cashier') {
      perms[m] = { view: ['Products', 'Transactions', 'Customers'].includes(m), edit: ['Transactions', 'Customers'].includes(m), del: false }
    } else {
      perms[m] = { view: ['Products', 'Inventory', 'Transactions', 'Customers'].includes(m), edit: false, del: false }
    }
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

function resolveRemotePhoto(rawUrl, baseUrl = '') {
  const val = String(rawUrl || '').trim()
  if (!val) return ''
  if (/^(https?:\/\/|data:)/i.test(val)) return val
  if (baseUrl) return `${baseUrl.replace(/\/$/, '')}/${val.replace(/^\//, '')}`
  return ''
}

function nextStaffCode(usedCodes) {
  let n = 1
  while (usedCodes.has(`ML-STF-${String(n).padStart(3, '0')}`)) n += 1
  const code = `ML-STF-${String(n).padStart(3, '0')}`
  usedCodes.add(code)
  return code
}

async function upsertStaffMember(centralClient, usedCodes, member) {
  const email = String(member.email || '').trim().toLowerCase()
  if (!email) return

  const { rows: existing } = await centralClient.query(
    'SELECT id, orgs, photo, role FROM public.staff WHERE lower(email) = lower($1) LIMIT 1',
    [email]
  )

  if (existing.length > 0) {
    const row = existing[0]
    const mergedOrgs = Array.from(new Set([...(row.orgs || []), ...(member.orgs || [])]))
    const nextPhoto = row.photo || member.photo || ''
    await centralClient.query(
      'UPDATE public.staff SET orgs = $1, photo = $2 WHERE id = $3',
      [mergedOrgs, nextPhoto, row.id]
    )
    return
  }

  const code = nextStaffCode(usedCodes)
  const role = member.role || 'Staff'
  await centralClient.query(
    `INSERT INTO public.staff (
       staff_code, name, email, phone, address, role, orgs, status, employment, hired, avatar, photo, perms, last_login
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14)
     ON CONFLICT (staff_code) DO NOTHING`,
    [
      code,
      member.name,
      email,
      member.phone || '',
      member.address || '',
      role,
      member.orgs || [],
      member.status || 'Active',
      member.employment || 'Full-time',
      member.hired || new Date().toISOString().slice(0, 10),
      makeInitials(member.name),
      member.photo || '',
      JSON.stringify(buildPermsForRole(role)),
      member.lastLogin ? new Date(member.lastLogin).toISOString().slice(0, 10) : 'Never',
    ]
  )
}

async function pullOrgStaffFromDb(centralClient, usedCodes, dbUrl, orgName, assetBaseUrl = '') {
  if (!dbUrl) return
  const client = new pg.Client({ connectionString: dbUrl, ssl: { rejectUnauthorized: false } })
  try {
    await client.connect()
    const { rows: tbls } = await client.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('staff', 'users', 'profiles')"
    )
    const tableSet = new Set(tbls.map(t => t.table_name))

    const { rows: authUsers } = await client.query(
      'SELECT email, raw_user_meta_data, created_at, last_sign_in_at FROM auth.users ORDER BY created_at ASC'
    ).catch(() => ({ rows: [] }))
    const authByEmail = new Map(
      authUsers
        .filter(a => a.email)
        .map(a => [String(a.email).trim().toLowerCase(), a])
    )

    if (tableSet.has('staff')) {
      const { rows } = await client.query('SELECT * FROM public.staff')
      for (const r of rows) {
        const name = r.name || [r.first_name, r.last_name].filter(Boolean).join(' ') || r.email || 'Staff Member'
        await upsertStaffMember(centralClient, usedCodes, {
          name,
          email: r.email,
          phone: r.phone || '',
          address: r.address || '',
          role: normalizeStaffRole(r.role),
          orgs: [orgName],
          status: String(r.status || 'Active').toLowerCase() === 'inactive' ? 'Inactive' : 'Active',
          employment: r.employment || 'Full-time',
          photo: resolveRemotePhoto(r.photo || r.avatar_url || r.avatar, assetBaseUrl),
        })
      }
    }

    if (tableSet.has('users')) {
      const { rows } = await client.query("SELECT * FROM public.users WHERE lower(coalesce(role, '')) <> 'customer' ORDER BY id ASC")
      for (const u of rows) {
        const name = u.name || [u.first_name, u.last_name].filter(Boolean).join(' ') || u.email || 'Org Admin'
        await upsertStaffMember(centralClient, usedCodes, {
          name,
          email: u.email,
          phone: u.phone || '',
          address: u.address || '',
          role: normalizeStaffRole(u.role),
          orgs: [orgName],
          status: String(u.status || 'Active').toLowerCase() === 'inactive' ? 'Inactive' : 'Active',
          employment: 'Full-time',
          photo: resolveRemotePhoto(u.avatar_url || u.photo || u.avatar, assetBaseUrl),
        })
      }
    }

    const profilesByEmail = new Map()
    if (tableSet.has('profiles')) {
      const { rows } = await client.query('SELECT * FROM public.profiles ORDER BY created_at ASC')
      for (const pr of rows) {
        const email = String(pr.email || '').trim().toLowerCase()
        if (!email) continue
        profilesByEmail.set(email, pr)
        const roleLower = String(pr.role || '').trim().toLowerCase()
        if (!roleLower || roleLower === 'customer') {
          await centralClient.query(
            "DELETE FROM public.staff WHERE lower(email) = lower($1) AND external_source = 'clay' AND role <> 'Super Admin'",
            [email]
          )
          continue
        }
        const au = authByEmail.get(email)
        const meta = au?.raw_user_meta_data || {}
        const name = pr.full_name || meta.full_name || meta.name || pr.email
        await upsertStaffMember(centralClient, usedCodes, {
          name,
          email,
          phone: pr.phone_number || meta.mobile || meta.phone || '',
          role: normalizeStaffRole(pr.role),
          orgs: [orgName],
          status: 'Active',
          employment: 'Full-time',
          hired: pr.created_at ? new Date(pr.created_at).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10),
          photo: resolveRemotePhoto(meta.avatar_url || meta.picture, assetBaseUrl),
          lastLogin: au?.last_sign_in_at || null,
        })
      }
    }

    for (const au of authUsers) {
      const email = String(au.email || '').trim().toLowerCase()
      if (!email) continue
      const meta = au.raw_user_meta_data || {}
      const profileRole = profilesByEmail.get(email)?.role || ''
      const rawRole = meta.role || meta.user_role || profileRole || ''
      if (!rawRole || String(rawRole).trim().toLowerCase() === 'customer') continue
      const name = meta.full_name || meta.name || [meta.first_name, meta.last_name].filter(Boolean).join(' ') || au.email
      await upsertStaffMember(centralClient, usedCodes, {
        name,
        email,
        phone: meta.mobile || meta.phone || '',
        role: normalizeStaffRole(rawRole),
        orgs: [orgName],
        status: 'Active',
        employment: 'Full-time',
        photo: resolveRemotePhoto(meta.avatar_url || meta.picture, assetBaseUrl),
        lastLogin: au.last_sign_in_at || null,
      })
    }
  } catch (err) {
    console.warn(`[sync staff ${orgName}]`, err.message)
  } finally {
    await client.end().catch(() => {})
  }
}

async function syncAdminsAndOrgStaff(existingCentralClient = null) {
  if (!process.env.SUPABASE_DB_URL) return
  const ownClient = !existingCentralClient
  const centralClient = existingCentralClient || new pg.Client({ connectionString: process.env.SUPABASE_DB_URL, ssl: { rejectUnauthorized: false } })
  try {
    if (ownClient) await centralClient.connect()

    const { rows: staffCountRows } = await centralClient.query('SELECT COUNT(*)::int AS c FROM public.staff')
    if ((staffCountRows[0]?.c || 0) > 0) return

    const { rows: codeRows } = await centralClient.query('SELECT staff_code FROM public.staff')
    const { rows: orgRows } = await centralClient.query('SELECT name FROM public.organizations ORDER BY code ASC')
    const { rows: adminRows } = await centralClient.query('SELECT * FROM minilikha_internal.admin_users ORDER BY created_at ASC')

    const usedCodes = new Set(codeRows.map(r => r.staff_code))
    const allOrgNames = orgRows.length > 0 ? orgRows.map(r => r.name) : ['Bead Charms', 'Crochet Products', 'Clay Figurines']

    for (const admin of adminRows) {
      const fullName = [admin.first_name, admin.last_name].filter(Boolean).join(' ') || 'Super Admin'
      await upsertStaffMember(centralClient, usedCodes, {
        name: fullName,
        email: admin.email,
        phone: admin.phone || '',
        role: normalizeStaffRole(admin.role || 'Super Admin'),
        orgs: allOrgNames,
        status: 'Active',
        employment: 'Full-time',
        hired: admin.created_at ? new Date(admin.created_at).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10),
        photo: admin.avatar_url || '',
        lastLogin: admin.last_login_at || null,
      })
    }

    await pullOrgStaffFromDb(centralClient, usedCodes, process.env.SUPABASE_BEAD_DB_URL, 'Bead Charms', process.env.BEAD_ASSET_BASE_URL || '')
    await pullOrgStaffFromDb(centralClient, usedCodes, process.env.SUPABASE_CROCHET_DB_URL, 'Crochet Products', process.env.CROCHET_ASSET_BASE_URL || '')
    await pullOrgStaffFromDb(centralClient, usedCodes, process.env.SUPABASE_CLAY_DB_URL, 'Clay Figurines', process.env.CLAY_ASSET_BASE_URL || '')
  } catch (err) {
    console.warn('[syncAdminsAndOrgStaff]', err.message)
  } finally {
    if (ownClient) await centralClient.end().catch(() => {})
  }
}

// Import existing Bead / Crochet / Clay records per organization when that org has no products yet
async function importLegacyOrgDataIfEmpty(existingCentralClient = null) {
  if (!process.env.SUPABASE_DB_URL) return
  const ownClient = !existingCentralClient
  const centralClient = existingCentralClient || new pg.Client({ connectionString: process.env.SUPABASE_DB_URL, ssl: { rejectUnauthorized: false } })
  try {
    if (ownClient) await centralClient.connect()

    const countForOrg = async (orgName) => {
      const { rows } = await centralClient.query('SELECT COUNT(*)::int AS c FROM public.products WHERE org_name = $1', [orgName])
      return rows[0]?.c || 0
    }

    if (process.env.SUPABASE_BEAD_DB_URL && (await countForOrg('Bead Charms')) === 0) {
    const bead = new pg.Client({ connectionString: process.env.SUPABASE_BEAD_DB_URL, ssl: { rejectUnauthorized: false } })
    try {
      await bead.connect()
      const { rows: beadProds } = await bead.query('SELECT * FROM public.products')
      for (const p of beadProds) {
        const stock = Number(p.stock ?? 0)
        const minStock = Number(p.min_stock ?? p.reorder_level ?? 10)
        const status = stock <= 0 ? 'Out of Stock' : stock <= minStock ? 'Low Stock' : 'In Stock'
        await centralClient.query(
          `INSERT INTO public.products (sku, org_name, name, category, description, retail, cost, stock, min_stock, status, image)
           VALUES ($1, 'Bead Charms', $2, $3, $4, $5, $6, $7, $8, $9, $10)
           ON CONFLICT (sku) DO NOTHING`,
          [p.sku, p.name, p.category || 'General', p.description || '', Number(p.retail || p.price || 0), Number(p.cost || 0), stock, minStock, status, p.image || '']
        )
        await centralClient.query(
          `INSERT INTO public.product_categories (org_name, name) VALUES ('Bead Charms', $1) ON CONFLICT DO NOTHING`,
          [p.category || 'General']
        )
      }

      const { rows: beadUsers } = await bead.query("SELECT * FROM public.users WHERE role <> 'admin'")
      for (const u of beadUsers) {
        const { rows: exists } = await centralClient.query('SELECT id FROM public.customers WHERE lower(email) = lower($1)', [u.email || ''])
        if (exists.length === 0) {
          await centralClient.query(
            'INSERT INTO public.customers (name, email, phone, orgs) VALUES ($1, $2, $3, $4)',
            [u.name, u.email || '', u.phone || '', ['Bead Charms']]
          )
        }
      }

      const { rows: beadOrders } = await bead.query('SELECT * FROM public.orders ORDER BY id ASC')
      const { rows: beadOrderItems } = await bead.query('SELECT * FROM public.order_items ORDER BY id ASC')
      for (const ord of beadOrders) {
        const items = beadOrderItems.filter(i => String(i.order_id) === String(ord.id))
        const pay = String(ord.payment_status || '').toLowerCase()
        const os = String(ord.order_status || '').toLowerCase()
        const status = (os === 'cancelled' || os === 'failed' || pay === 'failed') ? 'Cancelled'
          : (pay === 'paid' || ['delivered', 'completed', 'shipped'].includes(os)) ? 'Success' : 'Pending'
        const qty = items.reduce((s, i) => s + Number(i.quantity || 1), 0) || 1
        const summary = items.length > 1 ? `${items[0].product_name} (+${items.length - 1} more)` : (items[0]?.product_name || 'Order Items')
        const amount = Number(ord.total || 0)
        const subtotal = Math.round((amount / 1.12) * 100) / 100
        const taxAmount = Math.round((amount - subtotal) * 100) / 100
        const txDate = ord.placed_at ? new Date(ord.placed_at).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10)

        const { rows: custRow } = await centralClient.query('SELECT id FROM public.customers WHERE lower(name) = lower($1) LIMIT 1', [ord.customer_name])
        const { rows: txIns } = await centralClient.query(
          `INSERT INTO public.transactions (invoice_no, org_name, customer_id, customer_name, product_summary, division, tx_date, items_count, subtotal, tax_rate, tax_amount, amount, payment_method, status)
           VALUES ($1, 'Bead Charms', $2, $3, $4, 'Bead Charms', $5, $6, $7, 12, $8, $9, $10, $11)
           ON CONFLICT (invoice_no) DO NOTHING
           RETURNING id`,
          [ord.order_number, custRow[0]?.id || null, ord.customer_name, summary, txDate, qty, subtotal, taxAmount, amount, ord.payment_method || 'Cash', status]
        )
        if (txIns[0]?.id) {
          for (const it of items) {
            await centralClient.query(
              `INSERT INTO public.transaction_items (transaction_id, product_name, division, qty, unit_price, line_total)
               VALUES ($1, $2, 'Bead Charms', $3, $4, $5)`,
              [txIns[0].id, it.product_name, Number(it.quantity || 1), Number(it.unit_price || 0), Number(it.line_total || 0)]
            )
          }
          if (custRow[0]?.id && status === 'Success') {
            await centralClient.query(
              `UPDATE public.customers SET orders = orders + 1, total = total + $1, last_order = $2 WHERE id = $3`,
              [amount, txDate, custRow[0].id]
            )
          }
        }
      }
    } catch (err) {
      console.warn('[import bead]', err.message)
    } finally {
      await bead.end().catch(() => {})
    }
  }

  if (process.env.SUPABASE_CROCHET_DB_URL && (await countForOrg('Crochet Products')) === 0) {
    const crochet = new pg.Client({ connectionString: process.env.SUPABASE_CROCHET_DB_URL, ssl: { rejectUnauthorized: false } })
    try {
      await crochet.connect()
      const { rows: pmRows } = await crochet.query('SELECT * FROM public.product_management')
      for (const r of pmRows) {
        const vars = Array.isArray(r.variation_details) ? r.variation_details : []
        const stock = vars.reduce((s, v) => s + (Number(v.quantity) || 0), 0)
        const minStock = Number(r.lowstock_thereshold || 10)
        const status = stock <= 0 ? 'Out of Stock' : stock <= minStock ? 'Low Stock' : 'In Stock'
        await centralClient.query(
          `INSERT INTO public.products (sku, org_name, name, category, description, retail, cost, stock, min_stock, status, image)
           VALUES ($1, 'Crochet Products', $2, $3, $4, $5, 0, $6, $7, $8, $9)
           ON CONFLICT (sku) DO NOTHING`,
          [r.product_sku || `CRP-${r.product_id}`, r.product_name, r.product_category || 'General', r.product_description || '', Number(r.product_price || 0), stock, minStock, status, r.product_image || '']
        )
        await centralClient.query(
          `INSERT INTO public.product_categories (org_name, name) VALUES ('Crochet Products', $1) ON CONFLICT DO NOTHING`,
          [r.product_category || 'General']
        )
      }
    } catch (err) {
      console.warn('[import crochet]', err.message)
    } finally {
      await crochet.end().catch(() => {})
    }
  }

  if (process.env.SUPABASE_CLAY_DB_URL && (await countForOrg('Clay Figurines')) === 0) {
    const clay = new pg.Client({ connectionString: process.env.SUPABASE_CLAY_DB_URL, ssl: { rejectUnauthorized: false } })
    try {
      await clay.connect()
      const clayAssetBase = (process.env.CLAY_ASSET_BASE_URL || '').replace(/\/$/, '')

      const { rows: clayCats } = await clay.query('SELECT * FROM public.categories WHERE coalesce(is_active, true) = true ORDER BY created_at ASC')
      const catById = new Map(clayCats.map(c => [String(c.category_id), c.category_name]))
      for (const c of clayCats) {
        if (c.category_name) {
          await centralClient.query(
            `INSERT INTO public.product_categories (org_name, name) VALUES ('Clay Figurines', $1) ON CONFLICT DO NOTHING`,
            [c.category_name]
          )
        }
      }

      const { rows: clayProds } = await clay.query('SELECT * FROM public.products ORDER BY created_at ASC')
      for (const p of clayProds) {
        const sku = `CF-${String(p.product_id).replace(/-/g, '').slice(0, 6).toUpperCase()}`
        const category = catById.get(String(p.category_id)) || 'General'
        const stock = p.is_available === false ? 0 : 15
        const minStock = 5
        const status = stock <= 0 ? 'Out of Stock' : stock <= minStock ? 'Low Stock' : 'In Stock'
        const rawImg = String(p.image_url || '').trim()
        const img = !rawImg ? ''
          : /^(https?:\/\/|data:)/i.test(rawImg) ? rawImg
          : clayAssetBase ? `${clayAssetBase}/${rawImg.replace(/^\//, '')}`
          : rawImg
        await centralClient.query(
          `INSERT INTO public.products (sku, org_name, name, category, description, retail, cost, stock, min_stock, status, image)
           VALUES ($1, 'Clay Figurines', $2, $3, $4, $5, 0, $6, $7, $8, $9)
           ON CONFLICT (sku) DO NOTHING`,
          [sku, p.product_name, category, p.description || '', Number(p.price || 0), stock, minStock, status, img]
        )
        await centralClient.query(
          `INSERT INTO public.product_categories (org_name, name) VALUES ('Clay Figurines', $1) ON CONFLICT DO NOTHING`,
          [category]
        )
      }

      const { rows: authUsers } = await clay.query('SELECT email, raw_user_meta_data FROM auth.users').catch(() => ({ rows: [] }))
      const authByEmail = new Map(authUsers.filter(a => a.email).map(a => [String(a.email).trim().toLowerCase(), a]))

      const { rows: clayCustomers } = await clay.query("SELECT * FROM public.profiles WHERE lower(coalesce(role, '')) = 'customer' ORDER BY created_at ASC")
      for (const u of clayCustomers) {
        const email = String(u.email || '').trim().toLowerCase()
        if (!email) continue
        const meta = authByEmail.get(email)?.raw_user_meta_data || {}
        const phone = u.phone_number || meta.mobile || meta.phone || ''
        const { rows: exists } = await centralClient.query('SELECT id, orgs FROM public.customers WHERE lower(email) = lower($1) LIMIT 1', [email])
        if (exists.length === 0) {
          await centralClient.query(
            'INSERT INTO public.customers (name, email, phone, orgs) VALUES ($1, $2, $3, $4)',
            [u.full_name || email, email, phone, ['Clay Figurines']]
          )
        } else {
          const merged = Array.from(new Set([...(exists[0].orgs || []), 'Clay Figurines']))
          await centralClient.query('UPDATE public.customers SET orgs = $1 WHERE id = $2', [merged, exists[0].id])
        }
      }

      const { rows: clayOrders } = await clay.query('SELECT * FROM public.orders ORDER BY created_at ASC')
      const { rows: clayItems } = await clay.query('SELECT * FROM public.order_items ORDER BY created_at ASC')
      for (const ord of clayOrders) {
        const items = clayItems.filter(i => String(i.order_id) === String(ord.order_id))
        const rawStatus = String(ord.status || '').trim().toLowerCase()
        const rawLogistics = String(ord.logistics_status || '').trim().toLowerCase()
        const status = (rawLogistics.includes('cancel') || rawStatus.includes('cancel') || rawStatus === 'failed' || rawLogistics === 'failed')
          ? 'Cancelled'
          : (['delivered', 'completed', 'picked up', 'received'].includes(rawLogistics) || ['delivered', 'completed', 'paid', 'success'].includes(rawStatus))
            ? 'Success'
            : 'Pending'
        const qty = items.reduce((s, i) => s + Number(i.quantity || 1), 0) || 1
        const summary = items.length > 1 ? `${items[0].product_name} (+${items.length - 1} more)` : (items[0]?.product_name || 'Order Items')
        const amount = Number(ord.total_amount || 0)
        const subtotal = Number(ord.subtotal || amount)
        const taxAmount = Math.max(0, Math.round((amount - subtotal) * 100) / 100)
        const txDate = ord.created_at ? new Date(ord.created_at).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10)

        const { rows: custRow } = await centralClient.query(
          'SELECT id FROM public.customers WHERE lower(email) = lower($1) OR lower(name) = lower($2) LIMIT 1',
          [ord.customer_email || '', ord.customer_name || '']
        )
        const { rows: txIns } = await centralClient.query(
          `INSERT INTO public.transactions (invoice_no, org_name, customer_id, customer_name, product_summary, division, tx_date, items_count, subtotal, tax_rate, tax_amount, amount, payment_method, status)
           VALUES ($1, 'Clay Figurines', $2, $3, $4, 'Clay Figurines', $5, $6, $7, 12, $8, $9, $10, $11)
           ON CONFLICT (invoice_no) DO NOTHING
           RETURNING id`,
          [ord.order_number, custRow[0]?.id || null, ord.customer_name || 'Customer', summary, txDate, qty, subtotal, taxAmount, amount, ord.payment_method || 'Cash', status]
        )
        if (txIns[0]?.id) {
          for (const it of items) {
            const unitPrice = Number(it.unit_price || 0)
            const q = Number(it.quantity || 1)
            const { rows: prodMatch } = await centralClient.query(
              "SELECT id FROM public.products WHERE org_name = 'Clay Figurines' AND lower(name) = lower($1) LIMIT 1",
              [it.product_name || '']
            )
            await centralClient.query(
              `INSERT INTO public.transaction_items (transaction_id, product_id, product_name, division, qty, unit_price, line_total)
               VALUES ($1, $2, $3, 'Clay Figurines', $4, $5, $6)`,
              [txIns[0].id, prodMatch[0]?.id || null, it.product_name, q, unitPrice, Math.round(q * unitPrice * 100) / 100]
            )
          }
          if (custRow[0]?.id && status === 'Success') {
            await centralClient.query(
              'UPDATE public.customers SET orders = orders + 1, total = total + $1, last_order = $2 WHERE id = $3',
              [amount, txDate, custRow[0].id]
            )
          }
        }
      }
      console.log(`  [AUTO-SYNC] Imported Clay Figurines (${clayProds.length} products, ${clayCustomers.length} customers, ${clayOrders.length} orders)`)
    } catch (err) {
      console.warn('[import clay]', err.message)
    } finally {
      await clay.end().catch(() => {})
    }
  }
  } finally {
    if (ownClient) await centralClient.end().catch(() => {})
  }
}

export async function runStartupCheck() {
  console.log('\n=== MiniLikha_SuperAdmin Database Startup Check ===')
  const results = []

  const sbClient = getSupabase()
  if (!sbClient || !process.env.SUPABASE_DB_URL) {
    console.error('  [FAIL] Missing SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, or SUPABASE_DB_URL')
    return false
  }

  // Check missing tables/columns OR edited/new SQL migrations & seeds via Postgres
  let needsMigration = false
  let hasChangedSql = false
  let tableSet = new Set()
  const pgClient = new pg.Client({ connectionString: process.env.SUPABASE_DB_URL, ssl: { rejectUnauthorized: false } })
  try {
    await pgClient.connect()
    results.push({ item: 'PostgreSQL Connection', ok: true })

    const { rows: existingTables } = await pgClient.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'"
    )
    tableSet = new Set(existingTables.map(r => r.table_name))
    const { rows: existingInternalTables } = await pgClient.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'minilikha_internal'"
    )
    const internalTableSet = new Set(existingInternalTables.map(r => r.table_name))

    for (const tbl of REQUIRED_TABLES) {
      if (!tableSet.has(tbl) && !internalTableSet.has(tbl)) needsMigration = true
    }

    for (const tbl of REQUIRED_INTERNAL_TABLES) {
      if (!internalTableSet.has(tbl) && !tableSet.has(tbl)) needsMigration = true
    }

    for (const [tbl, cols] of Object.entries(REQUIRED_COLUMNS)) {
      const schemaName = tableSet.has(tbl) ? 'public' : (internalTableSet.has(tbl) ? 'minilikha_internal' : null)
      if (!schemaName) { needsMigration = true; continue }
      const { rows: colRows } = await pgClient.query(
        'SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2',
        [schemaName, tbl]
      )
      const colSet = new Set(colRows.map(r => r.column_name))
      for (const c of cols) {
        if (!colSet.has(c)) needsMigration = true
      }
    }

    for (const [tbl, cols] of Object.entries(REQUIRED_INTERNAL_COLUMNS)) {
      const schemaName = internalTableSet.has(tbl) ? 'minilikha_internal' : (tableSet.has(tbl) ? 'public' : null)
      if (!schemaName) { needsMigration = true; continue }
      const { rows: colRows } = await pgClient.query(
        'SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2',
        [schemaName, tbl]
      )
      const colSet = new Set(colRows.map(r => r.column_name))
      for (const c of cols) {
        if (!colSet.has(c)) needsMigration = true
      }
    }

    if (!needsMigration) {
      const pending = await getPendingSqlChanges(pgClient)
      if (pending.changed.length > 0 || pending.seedChanged) {
        hasChangedSql = true
      }
    }
  } catch (err) {
    results.push({ item: 'PostgreSQL Connection', ok: false, detail: err.message })
  } finally {
    await pgClient.end().catch(() => {})
  }

  if (needsMigration) {
    console.log('  [INFO] Missing tables or columns detected — running migrations automatically...')
    await runMigrationsAndSeed({ forceAll: tableSet.size === 0 })
  } else if (hasChangedSql) {
    console.log('  [INFO] SQL code changes detected — applying updated migrations/seed automatically...')
    await runMigrationsAndSeed({ forceAll: false })
  } else {
    await importLegacyOrgDataIfEmpty()
    await syncAdminsAndOrgStaff()
  }

  // Verify every public table through Supabase REST client
  const sb = ensureSupabase()
  for (const tbl of REQUIRED_TABLES) {
    const { error } = await sb.from(tbl).select('*', { head: true, count: 'exact' })
    results.push({ item: `table:${tbl}`, ok: !error, detail: error?.message })
  }

  // Verify internal schema tables through PostgreSQL
  const verifyInternalClient = new pg.Client({ connectionString: process.env.SUPABASE_DB_URL, ssl: { rejectUnauthorized: false } })
  try {
    await verifyInternalClient.connect()
    for (const tbl of REQUIRED_INTERNAL_TABLES) {
      try {
        await verifyInternalClient.query(`SELECT 1 FROM minilikha_internal.${tbl} LIMIT 1`)
        results.push({ item: `internal:${tbl}`, ok: true })
      } catch (err) {
        results.push({ item: `internal:${tbl}`, ok: false, detail: err.message })
      }
    }
  } catch (err) {
    for (const tbl of REQUIRED_INTERNAL_TABLES) {
      results.push({ item: `internal:${tbl}`, ok: false, detail: err.message })
    }
  } finally {
    await verifyInternalClient.end().catch(() => {})
  }

  // Verify/create Storage bucket
  try {
    const { data: buckets, error: listErr } = await sb.storage.listBuckets()
    if (listErr) throw listErr
    if (!(buckets || []).some(b => b.name === STORAGE_BUCKET)) {
      const { error: createErr } = await sb.storage.createBucket(STORAGE_BUCKET, {
        public: true,
        fileSizeLimit: 5 * 1024 * 1024,
      })
      if (createErr) throw createErr
    }
    results.push({ item: `storage:${STORAGE_BUCKET}`, ok: true })
  } catch (err) {
    results.push({ item: `storage:${STORAGE_BUCKET}`, ok: false, detail: err.message })
  }

  let allPassed = true
  for (const r of results) {
    if (r.ok) {
      console.log(`  [PASS] ${r.item}`)
    } else {
      allPassed = false
      console.log(`  [FAIL] ${r.item}${r.detail ? ` — ${r.detail}` : ''}`)
    }
  }
  console.log('=================================================\n')
  return allPassed
}
