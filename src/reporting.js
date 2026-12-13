const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function getReportPeriodOptions(transactions, mode, timeZone = 'Asia/Manila') {
  if (!['year', 'quarter', 'month', 'day'].includes(mode)) return []
  const transactionDates = transactions
    .map(transaction => getReportDateParts(transaction.date, timeZone))
    .filter(Boolean)

  if (mode === 'year') {
    const currentYear = getReportDateParts(new Date(), timeZone).year
    const latestYear = Math.max(2023, currentYear, ...transactionDates.map(date => date.year))
    return Array.from({ length: latestYear - 2023 + 1 }, (_, index) => {
      const year = String(2023 + index)
      return { value: year, label: year }
    })
  }

  const dates = transactionDates
    .filter(date => date.year >= 2023)
    .sort((a, b) => getReportDateKey(a).localeCompare(getReportDateKey(b)))
  const keys = new Set(dates.map(date => {
    if (mode === 'quarter') return `${date.year}-Q${Math.floor(date.month / 3) + 1}`
    if (mode === 'month') return `${date.year}-${String(date.month + 1).padStart(2, '0')}`
    return getReportDateKey(date)
  }))

  const dayFormatter = mode === 'day'
    ? new Intl.DateTimeFormat('en-PH', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      })
    : null
  return [...keys].sort().map(value => {
    if (mode === 'quarter') {
      const [year, quarter] = value.split('-Q')
      return { value, label: `Q${quarter} ${year}` }
    }
    if (mode === 'month') {
      const [year, month] = value.split('-').map(Number)
      return { value, label: `${MONTHS[month - 1]} ${year}` }
    }
    const [year, month, day] = value.split('-').map(Number)
    const date = new Date(Date.UTC(year, month - 1, day))
    const label = dayFormatter.format(date)
    return { value, label }
  })
}

export function getReportDateParts(value, timeZone = 'Asia/Manila') {
  if (!value) return null
  const raw = String(value).trim()
  const dateOnly = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (dateOnly) {
    return { year: Number(dateOnly[1]), month: Number(dateOnly[2]) - 1, day: Number(dateOnly[3]) }
  }
  const date = value instanceof Date ? value : new Date(raw)
  if (Number.isNaN(date.getTime())) return null
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date).filter(part => part.type !== 'literal').map(part => [part.type, part.value])
  )
  return { year: Number(parts.year), month: Number(parts.month) - 1, day: Number(parts.day) }
}

export function getReportDateKey({ year, month, day }) {
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function fromUtcDate(date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`
}

export function getReportPeriodRange(period) {
  if (!period) return null
  const start = period.mode === 'year'
    ? new Date(Date.UTC(period.year, 0, 1))
    : period.mode === 'quarter'
      ? new Date(Date.UTC(period.year, Math.floor(period.month / 3) * 3, 1))
      : period.mode === 'month'
        ? new Date(Date.UTC(period.year, period.month, 1))
        : new Date(Date.UTC(period.year, period.month, period.day))
  const end = period.mode === 'year'
    ? new Date(Date.UTC(period.year + 1, 0, 1))
    : period.mode === 'quarter'
      ? new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 3, 1))
      : period.mode === 'month'
        ? new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1))
        : new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() + 1))
  return { from: fromUtcDate(start), to: fromUtcDate(end) }
}

export function getPreviousReportPeriod(period) {
  if (!period) return null
  if (period.mode === 'year') return { ...period, year: period.year - 1 }
  if (period.mode === 'quarter') {
    const previous = new Date(Date.UTC(period.year, period.month - 3, 1))
    return { ...period, year: previous.getUTCFullYear(), month: previous.getUTCMonth() }
  }
  if (period.mode === 'month') {
    const previous = new Date(Date.UTC(period.year, period.month - 1, 1))
    return { ...period, year: previous.getUTCFullYear(), month: previous.getUTCMonth() }
  }
  const previous = new Date(Date.UTC(period.year, period.month, period.day - 1))
  return { ...period, year: previous.getUTCFullYear(), month: previous.getUTCMonth(), day: previous.getUTCDate() }
}

export function isTransactionInPeriod(transaction, period, timeZone = 'Asia/Manila') {
  if (!period) return true
  const date = getReportDateParts(transaction.date, timeZone)
  if (!date || date.year !== period.year) return false
  if (period.mode === 'year') return true
  if (period.mode === 'quarter') return Math.floor(date.month / 3) === Math.floor(period.month / 3)
  if (date.month !== period.month) return false
  return period.mode === 'month' || date.day === period.day
}

export function buildSalesBuckets(transactions, period, timeZone, orgs, netSales) {
  if (period?.mode === 'day') return []
  const buckets = new Map()
  for (const transaction of transactions) {
    const date = getReportDateParts(transaction.date, timeZone)
    if (!date) continue
    const bucketType = !period ? 'year' : period.mode === 'month' ? 'day' : 'month'
    const key = bucketType === 'year'
      ? String(date.year)
      : bucketType === 'day'
        ? getReportDateKey(date)
        : `${date.year}-${String(date.month + 1).padStart(2, '0')}`
    const bucket = buckets.get(key) || { key, year: date.year, month: date.month, day: date.day, txs: [], units: 0 }
    bucket.txs.push(transaction)
    bucket.units += (transaction.status === 'Cancelled' || transaction.status === 'Failed') ? 0 : Number(transaction.items || 0)
    buckets.set(key, bucket)
  }

  let slots = []
  if (!period) {
    slots = [...new Set([...buckets.values()].map(bucket => bucket.year))]
      .sort((a, b) => a - b)
      .map(year => ({ key: String(year), label: String(year), year, month: 0, day: 1 }))
  } else if (period.mode === 'year' || period.mode === 'quarter') {
    const startMonth = period.mode === 'year' ? 0 : Math.floor(period.month / 3) * 3
    const count = period.mode === 'year' ? 12 : 3
    slots = Array.from({ length: count }, (_, index) => {
      const month = startMonth + index
      return {
        key: `${period.year}-${String(month + 1).padStart(2, '0')}`,
        label: MONTHS[month],
        year: period.year,
        month,
        day: 1,
      }
    })
  } else if (period.mode === 'month') {
    const count = new Date(Date.UTC(period.year, period.month + 1, 0)).getUTCDate()
    slots = Array.from({ length: count }, (_, index) => {
      const day = index + 1
      return {
        key: getReportDateKey({ year: period.year, month: period.month, day }),
        label: String(day),
        year: period.year,
        month: period.month,
        day,
      }
    })
  }

  return slots.map(slot => {
    const bucket = buckets.get(slot.key)
    const txs = bucket?.txs || []
    return {
      ...slot,
      net_sales: netSales(txs, orgs),
      orders: txs.length,
      units: bucket?.units || 0,
    }
  })
}
