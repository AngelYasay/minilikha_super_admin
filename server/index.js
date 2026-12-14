import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import morgan from 'morgan'
import jwt from 'jsonwebtoken'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import authRoutes from './routes/auth.js'
import organizationsRoutes from './routes/organizations.js'
import { productsRouter, categoriesRouter } from './routes/products.js'
import { inventoryRouter, materialsRouter } from './routes/inventory.js'
import customersRoutes from './routes/customers.js'
import transactionsRoutes from './routes/transactions.js'
import staffRoutes from './routes/staff.js'
import suppliersRoutes from './routes/suppliers.js'
import notificationsRoutes from './routes/notifications.js'
import { activityLogsRouter, settingsRouter, securityQuestionsRouter } from './routes/settings.js'
import reportsRoutes from './routes/reports.js'
import uploadsRoutes from './routes/uploads.js'
import syncRoutes from './routes/sync.js'
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js'
import { getUserOrgIds, isSuperAdmin, pruneInMemorySessions, verifyActiveSession } from './middleware/auth.js'
import { pruneRecoveryAttempts } from './lib/recoveryRateLimit.js'
import { getSupabase } from './lib/supabase.js'
import { closeCentralPool, queryCentral } from './lib/centralDb.js'
import { runStartupCheck } from './lib/startupCheck.js'
import { addSseClient, setCentralRealtimeHandler, setOrgRealtimeHandler, startSupabaseRealtime } from './lib/realtime.js'
import { startCodeAndDbAutoSync } from './lib/autoSync.js'
import { ensureOrgRealtimePublications, pushChangeToOrgDb, scheduleOrgPull, startBackgroundOrgSyncJob, syncAllOrganizations } from './lib/orgSync.js'
import {
  ensurePersonRealtimePublications,
  handlePersonRealtimeChange,
  isPersonSyncTable,
  startPersonSyncScheduler,
  syncAllPeople,
} from './lib/personSync.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const distDir = path.resolve(__dirname, '../dist')
const distIndex = path.join(distDir, 'index.html')

const BOOT_ID = randomUUID()

const app = express()
const HOST = process.env.HOST || '0.0.0.0'
const PORT = parseInt(process.env.PORT || '4000', 10)
const allowedOrigins = new Set(
  [
    ...String(process.env.CLIENT_ORIGIN || 'http://localhost:5173')
      .split(',')
      .map(s => s.trim().replace(/\/+$/, ''))
      .filter(Boolean),
    process.env.RENDER_EXTERNAL_URL,
    process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '',
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : '',
  ]
    .filter(Boolean)
    .map(s => String(s).replace(/\/+$/, ''))
)

app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginResourcePolicy: { policy: 'cross-origin' },
}))
app.use(cors({
  origin: (origin, cb) => {
    if (
      !origin ||
      allowedOrigins.has(origin.replace(/\/+$/, '')) ||
      /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin) ||
      (process.env.VERCEL && /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin))
    ) {
      cb(null, true)
    } else {
      cb(new Error('Not allowed by CORS'))
    }
  },
  credentials: true,
}))
app.use(morgan('dev'))
app.use(express.json({ limit: '15mb' }))
app.use(express.urlencoded({ extended: true, limit: '15mb' }))

const healthHandler = (_req, res) => {
  res.status(200).json({
    ok: true,
    service: 'minilikha-server',
    bootId: BOOT_ID,
    supabaseConfigured: Boolean(getSupabase()),
    timestamp: new Date().toISOString(),
  })
}

app.get('/health', healthHandler)
app.get('/api/health', healthHandler)

// Authenticated Server-Sent Events stream backed by Supabase Realtime
app.get('/api/events', async (req, res) => {
  const token = String(req.query.token || '').trim() || (req.headers.authorization || '').replace(/^Bearer\s+/i, '')
  if (!token || !process.env.JWT_SECRET) {
    return res.status(401).json({ error: 'Authentication required.' })
  }
  let user = null
  try {
    user = jwt.verify(token, process.env.JWT_SECRET)
    const sessionCheck = await verifyActiveSession(user)
    if (!sessionCheck.ok) {
      return res.status(401).json({ error: sessionCheck.reason || 'Invalid or expired session token.' })
    }
  } catch {
    return res.status(401).json({ error: 'Invalid or expired session token.' })
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  })
  res.write(`data: ${JSON.stringify({ type: 'connected', bootId: BOOT_ID, ts: Date.now() })}\n\n`)

  const filterOrgId = req.query.orgId ? String(req.query.orgId).trim() : null
  const remove = addSseClient(res, user, filterOrgId)
  const heartbeat = setInterval(() => {
    try { res.write(': ping\n\n') } catch {}
  }, 25000)

  req.on('close', () => {
    clearInterval(heartbeat)
    remove()
  })
})

let lastVercelSyncAt = 0
let inFlightVercelSync = null
const VERCEL_SYNC_INTERVAL_MS = 15000

function maybeSyncOnVercel(req, _res, next) {
  if (!process.env.VERCEL || req.method !== 'GET') return next()
  const now = Date.now()
  if (!inFlightVercelSync && now - lastVercelSyncAt >= VERCEL_SYNC_INTERVAL_MS) {
    lastVercelSyncAt = now
    inFlightVercelSync = Promise.all([
      syncAllOrganizations({ triggerType: 'vercel-auto' }),
      syncAllPeople({ triggerType: 'vercel-auto' }),
    ])
      .catch(err => console.warn('[vercel auto-sync]', err.message))
      .finally(() => {
        inFlightVercelSync = null
      })
  }
  if (!inFlightVercelSync) return next()
  // Wait up to 12s so org transactions/sales finish syncing before Vercel suspends the lambda
  Promise.race([
    inFlightVercelSync,
    new Promise(resolve => setTimeout(resolve, 12000)),
  ]).finally(() => next())
}

app.use('/api/auth', authRoutes)
app.use('/api/organizations', maybeSyncOnVercel, organizationsRoutes)
app.use('/api/products', maybeSyncOnVercel, productsRouter)
app.use('/api/categories', categoriesRouter)
app.use('/api/inventory', maybeSyncOnVercel, inventoryRouter)
app.use('/api/materials', maybeSyncOnVercel, materialsRouter)
app.use('/api/customers', maybeSyncOnVercel, customersRoutes)
app.use('/api/transactions', maybeSyncOnVercel, transactionsRoutes)
app.use('/api/staff', maybeSyncOnVercel, staffRoutes)
app.use('/api/suppliers', suppliersRoutes)
app.use('/api/notifications', notificationsRoutes)
app.use('/api/settings', settingsRouter)
app.use('/api/security-questions', securityQuestionsRouter)
app.use('/api/activity-logs', activityLogsRouter)
app.use('/api/reports', maybeSyncOnVercel, reportsRoutes)
app.use('/api/uploads', uploadsRoutes)
app.use('/api/sync', syncRoutes)

app.use('/api', notFoundHandler)

if (fs.existsSync(distIndex)) {
  app.use(express.static(distDir))
  app.get('*', (_req, res) => {
    res.sendFile(distIndex)
  })
} else {
  app.get('/', (_req, res) => {
    res.status(200).json({ ok: true, service: 'minilikha-server', health: '/api/health' })
  })
  app.use(notFoundHandler)
}

app.use(errorHandler)

process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason instanceof Error ? reason.stack || reason.message : reason)
})

process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err?.stack || err)
})

function pruneExpiredAuthState() {
  pruneInMemorySessions()
  pruneRecoveryAttempts()
}

function startMaintenanceScheduler() {
  setTimeout(pruneExpiredAuthState, 30 * 1000)
  setInterval(pruneExpiredAuthState, 6 * 60 * 60 * 1000)
}

async function boot() {
  const server = app.listen(PORT, HOST, () => {
    console.log(`MiniLikha API server listening on http://${HOST}:${PORT}`)
  })
  server.on('error', (err) => {
    console.error('[server listen error]', err.message)
    process.exit(1)
  })
  server.requestTimeout = 120000
  server.keepAliveTimeout = 65000
  server.headersTimeout = 66000
  void queryCentral('SELECT 1').catch(err => console.warn('[central database warmup]', err.message))

  const shutdown = async () => {
    server.close(() => {})
    await closeCentralPool().catch(() => {})
    process.exit(0)
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)

  try {
    await runStartupCheck()
    setCentralRealtimeHandler(async (payload) => {
      const supportedTables = new Set([
        'product_categories',
        'products',
        'inventory_items',
        'raw_materials',
        'transactions',
        'staff',
      ])
      if (!supportedTables.has(payload?.table)) return

      const eventType = String(payload.eventType || '').toUpperCase()
      if (!['INSERT', 'UPDATE', 'DELETE'].includes(eventType)) return

      const row = payload.new && Object.keys(payload.new).length > 0 ? payload.new : null
      const oldRow = payload.old && Object.keys(payload.old).length > 0 ? payload.old : null
      const actor = String((row || oldRow)?.updated_by || '').trim()
      if (/(-sync|\bsync)$/i.test(actor)) return

      await pushChangeToOrgDb({
        tableName: payload.table,
        action: eventType,
        row,
        oldRow,
      })
    })
    setOrgRealtimeHandler((dbKey, payload) => {
      if (isPersonSyncTable(dbKey, payload.table)) {
        handlePersonRealtimeChange(dbKey, payload).catch(err => {
          console.error(`[person sync realtime ${dbKey}.${payload.table}] ${err.message}`)
        })
        return
      }
      scheduleOrgPull(dbKey, 'realtime')
    })
    startBackgroundOrgSyncJob()
    startPersonSyncScheduler()
    startMaintenanceScheduler()
    if (process.env.NODE_ENV !== 'production') {
      startCodeAndDbAutoSync()
    }
    Promise.all([ensureOrgRealtimePublications(), ensurePersonRealtimePublications()])
      .catch(err => console.warn('[realtime publications setup]', err.message))
      .finally(() => {
        startSupabaseRealtime()
        Promise.all([
          syncAllOrganizations({ triggerType: 'startup' }),
          syncAllPeople({ triggerType: 'startup' }),
        ])
          .then(([catalogResults, peopleResults]) => {
            console.log(`[startup sync] organization data: ${catalogResults.length} source(s); people: ${peopleResults.length} source(s)`)
          })
          .catch(err => console.error('[initial organization sync]', err.message))
      })
  } catch (err) {
    console.error('[startup check error]', err.message)
  }
}

if (!process.env.VERCEL) {
  boot()
}

export default app
