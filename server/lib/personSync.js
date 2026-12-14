import pg from 'pg'
import { PERSON_SYNC_CONFIG } from '../config/personSync.js'
import { broadcastChange } from './realtime.js'
import { getAllOrgConfigs, mirrorOrgImageToStorage } from './supabase.js'
import { getSyncCentralPool } from './centralDb.js'

const RECONCILIATION_INTERVAL_MS = 60 * 1000
const PAGE_SIZE = 500
const pgPools = new Map()
const activeOrgSyncs = new Map()
let reconciliationTimer = null

function getPool(connectionString) {
  if (!connectionString) throw new Error('A database connection string is required for person sync.')
  if (!pgPools.has(connectionString)) {
    const pool = new pg.Pool({
      connectionString,
      max: 3,
      idleTimeoutMillis: 60000,
      connectionTimeoutMillis: 10000,
      ssl: { rejectUnauthorized: false },
    })
    pool.on('error', error => console.error('[person sync database pool]', error.message))
    pgPools.set(connectionString, pool)
  }
  return pgPools.get(connectionString)
}

function quoteIdentifier(identifier) {
  return `"${String(identifier).replace(/"/g, '""')}"`
}

function getOrgConfig(dbKey) {
  const config = PERSON_SYNC_CONFIG[dbKey]
  const connection = getAllOrgConfigs().find(item => item.dbKey === dbKey)
  if (!config || !connection) throw new Error(`No person-sync configuration exists for organization key "${dbKey}".`)
  return { ...config, connection }
}

function getSourceConfig(dbKey, tableName) {
  const source = getOrgConfig(dbKey).tables[tableName]
  return source || null
}

export function isPersonSyncTable(dbKey, tableName) {
  return Boolean(getSourceConfig(dbKey, tableName))
}

export async function ensurePersonRealtimePublications() {
  const results = []
  for (const [dbKey, orgConfig] of Object.entries(PERSON_SYNC_CONFIG)) {
    const connection = getAllOrgConfigs().find(item => item.dbKey === dbKey)
    if (!connection?.dbUrl) {
      results.push({ dbKey, ok: false, error: 'Organization database connection string is missing.' })
      console.error(`[person sync realtime ${orgConfig.orgName}] Organization database connection string is missing.`)
      continue
    }

    const client = new pg.Client({
      connectionString: connection.dbUrl,
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 10000,
    })
    try {
      await client.connect()
      const { rows: publications } = await client.query(
        `SELECT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') AS enabled`
      )
      if (!publications[0]?.enabled) {
        throw new Error('The supabase_realtime publication is unavailable; enable Realtime for the source tables in Supabase.')
      }

      for (const tableName of Object.keys(orgConfig.tables)) {
        const { rows: tableRows } = await client.query(
          `SELECT EXISTS (
             SELECT 1 FROM information_schema.tables
             WHERE table_schema = 'public' AND table_name = $1 AND table_type = 'BASE TABLE'
           ) AS exists`,
          [tableName]
        )
        if (!tableRows[0]?.exists) {
          throw new Error(`Required source table public.${tableName} does not exist.`)
        }

        const { rows: publishedRows } = await client.query(
          `SELECT EXISTS (
             SELECT 1 FROM pg_publication_tables
             WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = $1
           ) AS published`,
          [tableName]
        )
        if (!publishedRows[0]?.published) {
          await client.query(`ALTER PUBLICATION supabase_realtime ADD TABLE public.${quoteIdentifier(tableName)}`)
        }
      }
      results.push({ dbKey, ok: true })
      console.log(`[person sync realtime ${orgConfig.orgName}] Source tables are in supabase_realtime.`)
    } catch (error) {
      const message = `${error.message} If the backend cannot update the publication, enable Realtime for these tables in the organization's Supabase dashboard.`
      results.push({ dbKey, ok: false, error: message })
      console.error(`[person sync realtime ${orgConfig.orgName}] ${message}`)
    } finally {
      await client.end().catch(error => console.warn(`[person sync ${orgConfig.orgName}] DB close failed: ${error.message}`))
    }
  }
  return results
}

function sourceColumns(source) {
  const columns = new Set([source.idColumn, source.roleColumn].filter(Boolean))
  for (const fieldMap of Object.values(source.fieldMap)) {
    for (const column of Object.values(fieldMap)) {
      if (column) columns.add(column)
    }
  }
  return [...columns]
}

async function validateSourceTable(client, tableName, source) {
  const { rows } = await client.query(
    `SELECT column_name
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1`,
    [tableName]
  )
  const existing = new Set(rows.map(row => row.column_name))
  if (existing.size === 0) throw new Error(`Required source table public.${tableName} is missing.`)
  const missing = sourceColumns(source).filter(column => !existing.has(column))
  if (missing.length) {
    throw new Error(`Source table public.${tableName} is missing mapped column(s): ${missing.join(', ')}.`)
  }
}

function mapEntityRow(dbKey, tableName, row, entity) {
  const source = getSourceConfig(dbKey, tableName)
  const fieldMap = source?.fieldMap?.[entity]
  if (!source || !fieldMap) return null
  const sourceId = row[fieldMap.sourceId]
  if (sourceId === null || sourceId === undefined || sourceId === '') {
    throw new Error(`Source table public.${tableName} has a ${entity} row without ${fieldMap.sourceId}.`)
  }
  const name = String(row[fieldMap.name] ?? '').trim()
  if (!name) {
    throw new Error(`Source table public.${tableName} record ${sourceId} has no mapped display name (${fieldMap.name}).`)
  }
  return {
    entity,
    sourceId: String(sourceId),
    name,
    email: String(row[fieldMap.email] ?? '').trim(),
    phone: String(row[fieldMap.phone] ?? '').trim(),
    address: String(row[fieldMap.address] ?? '').trim(),
    role: row[fieldMap.role] ?? '',
    status: row[fieldMap.status] ?? '',
    employment: row[fieldMap.employment] ?? '',
    hired: row[fieldMap.hired] ?? '',
    photo: String(row[fieldMap.photo] ?? '').trim(),
    staffCode: row[fieldMap.staffCode] ?? '',
    orders: Number(row[fieldMap.orders] ?? 0),
    total: Number(row[fieldMap.total] ?? 0),
    lastOrder: row[fieldMap.lastOrder] ?? '',
    externalId: `${source.externalIdPrefix || ''}${sourceId}`,
  }
}

function entitiesForRow(dbKey, tableName, row) {
  const source = getSourceConfig(dbKey, tableName)
  if (!source) return []
  const entityNames = Object.keys(source.fieldMap)
  if (!source.roleColumn) {
    return entityNames.map(entity => mapEntityRow(dbKey, tableName, row, entity))
  }
  const role = String(row[source.roleColumn] ?? '').trim().toLowerCase()
  const target = role === String(source.customerRole).toLowerCase() ? 'customers' : 'staff'
  return source.fieldMap[target] ? [mapEntityRow(dbKey, tableName, row, target)] : []
}

function normalizeRole(rawRole) {
  const cleaned = String(rawRole || '').trim().replace(/\s+/g, ' ')
  if (!cleaned) return 'Staff'
  const lower = cleaned.toLowerCase()
  if (lower === 'super admin' || lower === 'superadmin') return 'Super Admin'
  if (lower === 'admin') return 'Admin'
  if (lower === 'staff') return 'Staff'
  if (lower === 'manager') return 'Manager'
  if (lower === 'cashier') return 'Cashier'
  // Preserve exact multi-word org positions (e.g. "Clay Artist / Sculptor", "Production Clerk", "Dispatch Staff")
  return cleaned
}

function normalizeStatus(rawStatus) {
  const status = String(rawStatus || '').trim().toLowerCase()
  return status.includes('inactive') || status.includes('terminated') || status.includes('disabled')
    ? 'Inactive'
    : 'Active'
}

function initials(name) {
  return String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(part => part[0].toUpperCase())
    .join('') || 'ST'
}

async function findOrganization(client, dbKey, orgName) {
  const { rows } = await client.query(
    `SELECT id, name
       FROM public.organizations
      WHERE db_key = $1 OR lower(name) = lower($2)
      ORDER BY CASE WHEN db_key = $1 THEN 0 ELSE 1 END, created_at ASC
      LIMIT 1`,
    [dbKey, orgName]
  )
  if (!rows[0]) throw new Error(`No organizations row matches db_key "${dbKey}" / "${orgName}".`)
  return rows[0]
}

function personValues(dbKey, orgRow, person) {
  const common = {
    organization_id: orgRow.id,
    source_id: person.sourceId,
    org_id: orgRow.id,
    org_ids: [orgRow.id],
    orgs: [orgRow.name],
    name: person.name,
    email: person.email,
    phone: person.phone,
    external_source: dbKey,
    external_id: person.externalId,
    is_deleted: false,
    updated_by: `${orgRow.name} Sync`,
  }
  if (person.entity === 'customers') {
    return {
      ...common,
      orders: Number.isFinite(person.orders) ? person.orders : 0,
      total: Number.isFinite(person.total) ? person.total : 0,
      last_order: person.lastOrder ? String(person.lastOrder) : 'Today',
    }
  }
  const staffCode = String(person.staffCode || person.sourceId).trim()
  return {
    ...common,
    staff_code: `SYNC-${dbKey.toUpperCase()}-${staffCode}`.slice(0, 120),
    address: person.address,
    role: normalizeRole(person.role),
    status: normalizeStatus(person.status),
    employment: String(person.employment || 'Full-time'),
    hired: person.hired ? String(person.hired).slice(0, 10) : '',
    avatar: initials(person.name),
    photo: person.photo,
    perms: {},
    last_login: 'Just now',
  }
}

const PERSON_COLUMNS = {
  customers: [
    'organization_id', 'source_id', 'org_id', 'org_ids', 'orgs', 'name', 'email', 'phone',
    'orders', 'total', 'last_order', 'external_source', 'external_id', 'is_deleted',
    'updated_by',
  ],
  staff: [
    'organization_id', 'source_id', 'org_id', 'org_ids', 'orgs', 'staff_code', 'name', 'email',
    'phone', 'address', 'role', 'status', 'employment', 'hired', 'avatar', 'photo', 'perms',
    'last_login', 'external_source', 'external_id', 'is_deleted', 'updated_by',
  ],
}

function getUpdatableColumns(entity, fieldMap = null) {
  if (entity === 'staff') {
    return [
      'org_id', 'org_ids', 'orgs', 'staff_code', 'name', 'email',
      'phone', 'address', 'role', 'status', 'employment', 'hired', 'avatar', 'photo',
      'external_source', 'external_id', 'is_deleted', 'updated_by',
    ]
  }
  const cols = [
    'org_id', 'org_ids', 'orgs', 'name', 'email', 'phone',
    'external_source', 'external_id', 'is_deleted', 'updated_by',
  ]
  if (fieldMap?.orders) cols.push('orders')
  if (fieldMap?.total) cols.push('total')
  if (fieldMap?.lastOrder) cols.push('last_order')
  return cols
}

function isPersonUnchanged(existing, values, entity, fieldMap = null) {
  if (!existing || existing.is_deleted) return false
  if (String(existing.organization_id || '') !== String(values.organization_id || '')) return false
  if (String(existing.source_id || '') !== String(values.source_id || '')) return false
  if (String(existing.external_source || '') !== String(values.external_source || '')) return false
  if (String(existing.external_id || '') !== String(values.external_id || '')) return false
  const orgIds = Array.isArray(existing.org_ids) ? existing.org_ids.map(String) : []
  if (!orgIds.includes(String(values.org_id))) return false
  if ((existing.name || '') !== (values.name || '')) return false
  if ((existing.email || '') !== (values.email || '')) return false
  if ((existing.phone || '') !== (values.phone || '')) return false

  if (entity === 'customers') {
    if (fieldMap?.orders && Number(existing.orders ?? 0) !== Number(values.orders ?? 0)) return false
    if (fieldMap?.total && Math.round(Number(existing.total ?? 0) * 100) !== Math.round(Number(values.total ?? 0) * 100)) return false
    if (fieldMap?.lastOrder && String(existing.last_order || '') !== String(values.last_order || '')) return false
    return true
  }

  return (
    (existing.staff_code || '') === (values.staff_code || '') &&
    (existing.address || '') === (values.address || '') &&
    (existing.role || '') === (values.role || '') &&
    (existing.status || '') === (values.status || '') &&
    (existing.employment || '') === (values.employment || '') &&
    (existing.hired || '') === (values.hired || '') &&
    (existing.avatar || '') === (values.avatar || '') &&
    (existing.photo || '') === (values.photo || '')
  )
}

async function writeSyncLog(client, entry) {
  await client.query(
    `INSERT INTO minilikha_internal.sync_logs
      (organization_id, organization_name, entity, source_table, source_id, action, status, details, error_message)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
    [
      entry.organizationId || null,
      entry.organizationName || 'Unknown',
      entry.entity || 'people',
      entry.sourceTable || '',
      entry.sourceId || null,
      entry.action,
      entry.status || 'success',
      JSON.stringify(entry.details || {}),
      entry.errorMessage || '',
    ]
  )
}

async function notifyNewPerson(client, orgRow, person, recordId) {
  const typeLabel = person.entity === 'staff' ? 'staff' : 'customer'
  await client.query(
    `INSERT INTO minilikha_internal.notifications
      (text, type, nav, unread, time_label, ref_type, ref_id, ref_tab)
     VALUES ($1, 'info', $2, TRUE, 'Just now', $2, $3, NULL)`,
    [`New ${typeLabel} added from ${orgRow.name}: ${person.name}.`, person.entity, String(recordId)]
  )
}

async function upsertPerson(centralPool, orgRow, dbKey, tableName, person, triggerType, preloadedMatch = null, fieldMap = null) {
  let resolvedPerson = person
  if (person.entity === 'staff' && person.photo && (/^https?:\/\//i.test(person.photo) || person.photo.startsWith('data:image/'))) {
    const mirroredPhoto = await mirrorOrgImageToStorage(person.photo, 'staff', dbKey)
    if (mirroredPhoto && mirroredPhoto !== person.photo) {
      resolvedPerson = { ...person, photo: mirroredPhoto }
    }
  }
  const values = personValues(dbKey, orgRow, resolvedPerson)
  if (preloadedMatch && isPersonUnchanged(preloadedMatch, values, person.entity, fieldMap)) {
    return { recordId: preloadedMatch.id, inserted: false, updated: false }
  }
  const columns = PERSON_COLUMNS[person.entity]
  const updateColumns = getUpdatableColumns(person.entity, fieldMap)
  const client = await centralPool.connect()
  let recordId
  let inserted = false
  let updated = false
  try {
    await client.query('BEGIN')
    const aliases = [person.externalId, person.sourceId]
    const matches = preloadedMatch
      ? [preloadedMatch]
      : (await client.query(
          `SELECT *
             FROM public.${person.entity}
            WHERE (organization_id = $1 AND source_id = $2)
               OR (external_source = $3 AND external_id = ANY($4::text[]))
            ORDER BY CASE WHEN organization_id = $1 AND source_id = $2 THEN 0 ELSE 1 END
            LIMIT 1`,
          [orgRow.id, person.sourceId, dbKey, aliases]
        )).rows
    if (matches[0] && isPersonUnchanged(matches[0], values, person.entity, fieldMap)) {
      await client.query('COMMIT')
      return { recordId: matches[0].id, inserted: false, updated: false }
    }
    const params = columns.map(column => values[column])
    if (matches[0]) {
      const updates = updateColumns.map((column, index) => `${quoteIdentifier(column)} = $${index + 1}`)
      const updateValues = updateColumns.map(column => values[column])
      updateValues.push(matches[0].id)
      const { rows } = await client.query(
        `UPDATE public.${person.entity}
            SET ${updates.join(', ')}, organization_id = $${updateValues.length + 1},
                source_id = $${updateValues.length + 2}, synced_at = NOW()
          WHERE id = $${updateValues.length}
          RETURNING id`,
        [...updateValues, orgRow.id, person.sourceId]
      )
      recordId = rows[0]?.id || matches[0].id
      updated = true
    } else {
      const insertColumns = [...columns, 'synced_at']
      const placeholders = insertColumns.map((_, index) => `$${index + 1}`)
      const insertValues = [...params, new Date()]
      const assignments = updateColumns.map(column => `${quoteIdentifier(column)} = EXCLUDED.${quoteIdentifier(column)}`)
      assignments.push('synced_at = NOW()')
      const { rows } = await client.query(
        `INSERT INTO public.${person.entity} (${insertColumns.map(quoteIdentifier).join(', ')})
         VALUES (${placeholders.join(', ')})
         ON CONFLICT (organization_id, source_id) DO UPDATE SET ${assignments.join(', ')}
         RETURNING id, (xmax = 0) AS inserted`,
        insertValues
      )
      recordId = rows[0].id
      inserted = rows[0].inserted
      updated = !inserted
    }

    if (person.entity === 'staff' && (inserted || updated)) {
      await client.query(
        'UPDATE public.staff SET name = $1, synced_at = NOW() WHERE id = $2',
        [person.name, recordId]
      )
    }

    if (inserted && triggerType !== 'startup') {
      await notifyNewPerson(client, orgRow, person, recordId)
    }
    if (inserted || updated) {
      await writeSyncLog(client, {
        organizationId: orgRow.id,
        organizationName: orgRow.name,
        entity: person.entity,
        sourceTable: tableName,
        sourceId: person.sourceId,
        action: inserted ? 'insert' : 'upsert',
        details: { triggerType },
      })
    }
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK').catch(rollbackError => console.error('[person sync rollback]', rollbackError.message))
    throw error
  } finally {
    client.release()
  }

  if (inserted || updated) {
    broadcastChange(person.entity, inserted ? 'INSERT' : 'UPDATE', {
      recordId,
      orgId: orgRow.id,
      orgIds: [orgRow.id],
      updatedBy: `${orgRow.name} Sync`,
    })
  }
  if (inserted && triggerType !== 'startup') {
    broadcastChange('notifications', 'INSERT', { orgId: orgRow.id, orgIds: [orgRow.id] })
  }
  return { recordId, inserted, updated }
}

async function softDeletePerson(centralPool, orgRow, dbKey, sourceId, sourceTable, entities = ['staff', 'customers']) {
  let deleted = 0
  for (const entity of entities) {
    const source = getSourceConfig(dbKey, sourceTable)
    const aliases = source ? [`${source.externalIdPrefix || ''}${sourceId}`, String(sourceId)] : [String(sourceId)]
    const { rows } = await centralPool.query(
      `UPDATE public.${entity}
          SET is_deleted = TRUE, synced_at = NOW(), updated_by = $1
        WHERE is_deleted = FALSE
          AND ((organization_id = $2 AND source_id = $3)
            OR (external_source = $4 AND external_id = ANY($5::text[])))
        RETURNING id, org_id, org_ids`,
      [`${orgRow.name} Sync`, orgRow.id, String(sourceId), dbKey, aliases]
    )
    for (const record of rows) {
      deleted += 1
      await writeSyncLog(centralPool, {
        organizationId: orgRow.id,
        organizationName: orgRow.name,
        entity,
        sourceTable,
        sourceId,
        action: 'delete',
        details: { softDeleted: true },
      })
      broadcastChange(entity, 'UPDATE', {
        recordId: record.id,
        orgId: record.org_id || orgRow.id,
        orgIds: record.org_ids || [orgRow.id],
        updatedBy: `${orgRow.name} Sync`,
      })
    }
  }
  return deleted
}

async function getSourceRows(sourcePool, tableName, source) {
  await validateSourceTable(sourcePool, tableName, source)
  const columns = sourceColumns(source)
  const selected = columns.map(quoteIdentifier).join(', ')
  const table = `public.${quoteIdentifier(tableName)}`
  const idColumn = quoteIdentifier(source.idColumn)
  const rows = []
  let cursor = null
  while (true) {
    const result = cursor === null
      ? await sourcePool.query(`SELECT ${selected} FROM ${table} ORDER BY ${idColumn} LIMIT $1`, [PAGE_SIZE])
      : await sourcePool.query(`SELECT ${selected} FROM ${table} WHERE ${idColumn} > $1 ORDER BY ${idColumn} LIMIT $2`, [cursor, PAGE_SIZE])
    rows.push(...result.rows)
    if (result.rows.length < PAGE_SIZE) break
    cursor = result.rows[result.rows.length - 1][source.idColumn]
  }
  return rows
}

function sourceIdFromLegacyAlias(source, externalId) {
  if (!externalId) return null
  const value = String(externalId)
  if (source.externalIdPrefix && value.startsWith(source.externalIdPrefix)) {
    return value.slice(source.externalIdPrefix.length)
  }
  return value
}

async function reconcileMissingRows(centralPool, orgRow, dbKey, tableName, entity, activeIds, source) {
  const { rows } = await centralPool.query(
    `SELECT id, source_id, external_id
       FROM public.${entity}
      WHERE organization_id = $1
         OR (org_id = $1 AND external_source = $2)`,
    [orgRow.id, dbKey]
  )
  let deleted = 0
  for (const row of rows) {
    const sourceId = row.source_id || sourceIdFromLegacyAlias(source, row.external_id)
    if (!sourceId || activeIds.has(String(sourceId))) continue
    const { rows: changed } = await centralPool.query(
      `UPDATE public.${entity}
          SET is_deleted = TRUE, synced_at = NOW(), updated_by = $1
        WHERE id = $2 AND is_deleted = FALSE
        RETURNING id`,
      [`${orgRow.name} Sync`, row.id]
    )
    if (!changed.length) continue
    deleted += 1
    await writeSyncLog(centralPool, {
      organizationId: orgRow.id,
      organizationName: orgRow.name,
      entity,
      sourceTable: tableName,
      sourceId,
      action: 'reconcile-delete',
      details: { softDeleted: true },
    })
    broadcastChange(entity, 'UPDATE', {
      recordId: row.id,
      orgId: orgRow.id,
      orgIds: [orgRow.id],
      updatedBy: `${orgRow.name} Sync`,
    })
  }
  return deleted
}

async function loadExistingBySource(centralPool, orgRow, dbKey) {
  const result = { staff: new Map(), customers: new Map(), activeOther: { staff: new Set(), customers: new Set() } }
  for (const entity of ['staff', 'customers']) {
    const { rows } = await centralPool.query(
      `SELECT *
         FROM public.${entity}
        WHERE organization_id = $1
           OR (external_source = $2 AND external_id IS NOT NULL)`,
      [orgRow.id, dbKey]
    )
    for (const row of rows) {
      if (row.source_id != null) result[entity].set(`src:${row.source_id}`, row)
      if (row.external_id != null) result[entity].set(`ext:${row.external_id}`, row)
      if (!row.is_deleted) {
        if (row.source_id != null) result.activeOther[entity].add(String(row.source_id))
        if (row.external_id != null) result.activeOther[entity].add(String(row.external_id))
      }
    }
  }
  return result
}

async function syncOrganizationPeople(dbKey, triggerType) {
  const configured = getOrgConfig(dbKey)
  if (!configured.connection.dbUrl) throw new Error(`Connection string missing for ${configured.orgName}.`)
  const sourcePool = getPool(configured.connection.dbUrl)
  const centralPool = getSyncCentralPool(dbKey)
  let orgRow = null
  const activeByEntity = { staff: new Set(), customers: new Set() }
  let recordsSynced = 0
  const tables = Object.entries(configured.tables)

  try {
    orgRow = await findOrganization(centralPool, dbKey, configured.orgName)
    const preloaded = await loadExistingBySource(centralPool, orgRow, dbKey)
    for (const [tableName, source] of tables) {
      const rows = await getSourceRows(sourcePool, tableName, source)
      for (const row of rows) {
        let currentEntity = 'people'
        let currentSourceId = row[source.idColumn]
        try {
          const people = entitiesForRow(dbKey, tableName, row)
          for (const person of people) {
            currentEntity = person.entity
            currentSourceId = person.sourceId
            activeByEntity[person.entity].add(person.sourceId)
            const map = preloaded[person.entity]
            const existing = map.get(`src:${person.sourceId}`) || map.get(`ext:${person.externalId}`) || map.get(`ext:${person.sourceId}`) || null
            const fieldMap = source.fieldMap?.[person.entity] || null
            const result = await upsertPerson(centralPool, orgRow, dbKey, tableName, person, triggerType, existing, fieldMap)
            if (result.inserted || result.updated) recordsSynced += 1
            if (source.roleColumn) {
              const otherEntity = person.entity === 'staff' ? 'customers' : 'staff'
              const otherActive = preloaded.activeOther[otherEntity]
              if (otherActive.has(person.sourceId) || otherActive.has(person.externalId)) {
                recordsSynced += await softDeletePerson(centralPool, orgRow, dbKey, person.sourceId, tableName, [otherEntity])
              }
            }
          }
        } catch (error) {
          await writeSyncLog(centralPool, {
            organizationId: orgRow?.id || null,
            organizationName: orgRow?.name || configured.orgName,
            entity: currentEntity,
            sourceTable: tableName,
            sourceId: currentSourceId,
            action: 'upsert',
            status: 'failed',
            details: { triggerType },
            errorMessage: error.message,
          }).catch(logError => console.error(`[person sync ${orgRow?.name || configured.orgName}] Failed to persist row error log: ${logError.message}`))
          throw error
        }
      }
    }

    for (const [tableName, source] of tables) {
      for (const entity of Object.keys(source.fieldMap)) {
        recordsSynced += await reconcileMissingRows(
          centralPool,
          orgRow,
          dbKey,
          tableName,
          entity,
          activeByEntity[entity],
          source
        )
      }
    }
    if (recordsSynced > 0 || triggerType === 'manual') {
      await writeSyncLog(centralPool, {
        organizationId: orgRow.id,
        organizationName: orgRow.name,
        action: 'reconcile',
        status: 'success',
        details: { triggerType, recordsSynced },
      })
    }
    return { dbKey, organization: orgRow.name, recordsSynced }
  } catch (error) {
    await writeSyncLog(centralPool, {
      organizationId: orgRow?.id || null,
      organizationName: orgRow?.name || configured.orgName,
      action: 'reconcile',
      status: 'failed',
      details: { triggerType },
      errorMessage: error.message,
    }).catch(logError => console.error(`[person sync ${orgRow?.name || configured.orgName}] Failed to persist error log: ${logError.message}`))
    throw error
  }
}

export async function syncAllPeople({ triggerType = 'manual', targetDbKey = null } = {}) {
  const dbKeys = Object.keys(PERSON_SYNC_CONFIG).filter(dbKey => !targetDbKey || dbKey === targetDbKey)
  const results = await Promise.all(dbKeys.map(async dbKey => {
    if (activeOrgSyncs.has(dbKey)) return activeOrgSyncs.get(dbKey)
    const work = syncOrganizationPeople(dbKey, triggerType)
    activeOrgSyncs.set(dbKey, work)
    try {
      return await work
    } catch (error) {
      console.error(`[person sync ${dbKey}] ${error.message}`)
      return { dbKey, error: error.message }
    } finally {
      activeOrgSyncs.delete(dbKey)
    }
  }))
  return results
}

export async function handlePersonRealtimeChange(dbKey, payload) {
  const tableName = payload?.table
  const source = getSourceConfig(dbKey, tableName)
  if (!source) return
  const orgConfig = getOrgConfig(dbKey)
  const centralPool = getSyncCentralPool(dbKey)
  const eventType = String(payload.eventType || '').toUpperCase()
  let orgRow = null
  let sourceId = payload?.new?.[source.idColumn] ?? payload?.old?.[source.idColumn] ?? null
  try {
    orgRow = await findOrganization(centralPool, dbKey, orgConfig.orgName)
    if (eventType === 'DELETE') {
      if (sourceId === null || sourceId === undefined) {
        throw new Error(`Realtime DELETE for public.${tableName} did not include ${source.idColumn}.`)
      }
      const deleted = await softDeletePerson(centralPool, orgRow, dbKey, sourceId, tableName, Object.keys(source.fieldMap))
      if (!deleted) {
        await writeSyncLog(centralPool, {
          organizationId: orgRow.id,
          organizationName: orgRow.name,
          entity: Object.keys(source.fieldMap).join(','),
          sourceTable: tableName,
          sourceId,
          action: 'delete',
          details: { softDeleted: false, reason: 'No central source match.' },
        })
      }
      return
    }
    if (!['INSERT', 'UPDATE'].includes(eventType)) return

    const row = payload.new
    if (!row || row[source.idColumn] === null || row[source.idColumn] === undefined) {
      throw new Error(`Realtime ${eventType} for public.${tableName} did not include ${source.idColumn}.`)
    }
    const people = entitiesForRow(dbKey, tableName, row)
    for (const person of people) {
      sourceId = person.sourceId
      await upsertPerson(centralPool, orgRow, dbKey, tableName, person, 'realtime', null, source.fieldMap?.[person.entity] || null)
      if (source.roleColumn) {
        const otherEntity = person.entity === 'staff' ? 'customers' : 'staff'
        await softDeletePerson(centralPool, orgRow, dbKey, person.sourceId, tableName, [otherEntity])
      }
    }
  } catch (error) {
    await writeSyncLog(centralPool, {
      organizationId: orgRow?.id || null,
      organizationName: orgRow?.name || orgConfig.orgName,
      entity: Object.keys(source.fieldMap).join(',') || 'people',
      sourceTable: tableName,
      sourceId,
      action: eventType.toLowerCase() || 'realtime',
      status: 'failed',
      errorMessage: error.message,
    }).catch(logError => console.error(`[person sync ${orgConfig.orgName}] Failed to persist Realtime error log: ${logError.message}`))
    throw error
  }
}

export function startPersonSyncScheduler() {
  if (reconciliationTimer) return
  reconciliationTimer = setInterval(() => {
    syncAllPeople({ triggerType: 'reconciliation' }).catch(error => {
      console.error(`[person sync reconciliation] ${error.message}`)
    })
  }, RECONCILIATION_INTERVAL_MS)
  console.log('[person sync] One-way staff/customer reconciliation scheduled every 60 seconds.')
}
