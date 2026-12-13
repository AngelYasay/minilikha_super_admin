import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildSalesBuckets,
  getPreviousReportPeriod,
  getReportDateParts,
  getReportPeriodRange,
  isTransactionInPeriod,
} from '../src/reporting.js'
import {
  getDashboardPeriodBounds,
  getDashboardPeriodOptions,
  isWithinDashboardPeriodRange,
} from '../src/dashboardFilters.js'

const sales = [
  { date: '2026-01-03', status: 'Success', amount: 100, items: 2 },
  { date: '2026-10-02', status: 'Success', amount: 200, items: 3 },
  { date: '2026-10-14', status: 'Success', amount: 300, items: 4 },
  { date: '2026-11-01', status: 'Pending', amount: 50, items: 1 },
  { date: '2026-12-30', status: 'Success', amount: 400, items: 5 },
  { date: '2025-12-31', status: 'Success', amount: 75, items: 1 },
]

const netSales = rows => rows
  .filter(row => row.status === 'Success')
  .reduce((sum, row) => sum + row.amount, 0)

function inPeriod(period) {
  return sales.filter(row => isTransactionInPeriod(row, period))
}

test('year, quarter, month, and day ranges use inclusive starts and exclusive ends', () => {
  assert.deepEqual(getReportPeriodRange({ mode: 'year', year: 2026 }), { from: '2026-01-01', to: '2027-01-01' })
  assert.deepEqual(getReportPeriodRange({ mode: 'quarter', year: 2026, month: 9 }), { from: '2026-10-01', to: '2027-01-01' })
  assert.deepEqual(getReportPeriodRange({ mode: 'month', year: 2026, month: 9 }), { from: '2026-10-01', to: '2026-11-01' })
  assert.deepEqual(getReportPeriodRange({ mode: 'day', year: 2026, month: 9, day: 14 }), { from: '2026-10-14', to: '2026-10-15' })
})

test('timestamp grouping respects the selected timezone', () => {
  const timestamp = '2026-01-01T01:00:00.000Z'
  assert.deepEqual(getReportDateParts(timestamp, 'America/Los_Angeles'), { year: 2025, month: 11, day: 31 })
  assert.deepEqual(getReportDateParts(timestamp, 'Asia/Manila'), { year: 2026, month: 0, day: 1 })
})

test('drilling year to quarter to month to day preserves order and sales totals', () => {
  const orgs = []
  const year = { mode: 'year', year: 2026, month: 0, day: 1 }
  const q4 = { mode: 'quarter', year: 2026, month: 9, day: 1 }
  const october = { mode: 'month', year: 2026, month: 9, day: 1 }
  const october14 = { mode: 'day', year: 2026, month: 9, day: 14 }

  const yearOrders = inPeriod(year)
  const quarterOrders = inPeriod(q4)
  const monthOrders = inPeriod(october)
  const dayOrders = inPeriod(october14)

  assert.equal(yearOrders.length, 5)
  assert.equal(quarterOrders.length, 4)
  assert.equal(monthOrders.length, 2)
  assert.equal(dayOrders.length, 1)
  assert.equal(netSales(yearOrders), 1000)
  assert.equal(netSales(quarterOrders), 900)
  assert.equal(netSales(monthOrders), 500)
  assert.equal(netSales(dayOrders), 300)
  assert.equal(yearOrders.filter(row => row.status !== 'Cancelled').reduce((sum, row) => sum + row.items, 0), 15)
  assert.equal(quarterOrders.filter(row => row.status !== 'Cancelled').reduce((sum, row) => sum + row.items, 0), 13)
  assert.equal(monthOrders.filter(row => row.status !== 'Cancelled').reduce((sum, row) => sum + row.items, 0), 7)

  const yearBuckets = buildSalesBuckets(yearOrders, year, 'Asia/Manila', orgs, netSales)
  const quarterBuckets = buildSalesBuckets(quarterOrders, q4, 'Asia/Manila', orgs, netSales)
  const monthBuckets = buildSalesBuckets(monthOrders, october, 'Asia/Manila', orgs, netSales)
  assert.equal(yearBuckets.reduce((sum, bucket) => sum + bucket.net_sales, 0), netSales(yearOrders))
  assert.equal(yearBuckets.reduce((sum, bucket) => sum + bucket.orders, 0), yearOrders.length)
  assert.equal(yearBuckets.reduce((sum, bucket) => sum + bucket.units, 0), 15)
  assert.equal(quarterBuckets.reduce((sum, bucket) => sum + bucket.net_sales, 0), netSales(quarterOrders))
  assert.equal(quarterBuckets.reduce((sum, bucket) => sum + bucket.orders, 0), quarterOrders.length)
  assert.equal(quarterBuckets.reduce((sum, bucket) => sum + bucket.units, 0), 13)
  assert.equal(monthBuckets.reduce((sum, bucket) => sum + bucket.net_sales, 0), netSales(monthOrders))
  assert.equal(monthBuckets.reduce((sum, bucket) => sum + bucket.orders, 0), monthOrders.length)
  assert.equal(monthBuckets.reduce((sum, bucket) => sum + bucket.units, 0), 7)
  assert.equal(monthBuckets.find(bucket => bucket.day === 14).orders, dayOrders.length)
})

test('previous-period comparison keeps the same period level', () => {
  assert.deepEqual(getPreviousReportPeriod({ mode: 'year', year: 2026, month: 0, day: 1 }), { mode: 'year', year: 2025, month: 0, day: 1 })
  assert.deepEqual(getPreviousReportPeriod({ mode: 'quarter', year: 2026, month: 0, day: 1 }), { mode: 'quarter', year: 2025, month: 9, day: 1 })
  assert.deepEqual(getPreviousReportPeriod({ mode: 'month', year: 2026, month: 0, day: 1 }), { mode: 'month', year: 2025, month: 11, day: 1 })
  assert.deepEqual(getPreviousReportPeriod({ mode: 'day', year: 2026, month: 0, day: 1 }), { mode: 'day', year: 2025, month: 11, day: 31 })
})

test('dashboard period filters cover inclusive year, quarter, month, and day ranges', () => {
  const rows = [
    { date: '2020-02-04' },
    { date: '2023-11-02' },
    { date: '2024-12-31' },
    { date: '2025-01-03' },
    { date: '2025-04-01' },
    { date: '2025-04-30' },
    { date: '2026-01-01' },
  ]

  const years = getDashboardPeriodOptions(rows, 'year')
  const quarters = getDashboardPeriodOptions(rows, 'quarter')
  const months = getDashboardPeriodOptions(rows, 'month')
  const days = getDashboardPeriodOptions(rows, 'day')
  const latestYear = Math.max(getReportDateParts(new Date()).year, 2026)
  const expectedYears = Array.from({ length: latestYear - 2023 + 1 }, (_, index) => String(2023 + index))
  assert.deepEqual(years.map(option => option.value), expectedYears)
  assert.deepEqual(quarters.map(option => option.value), ['2023-Q4', '2024-Q4', '2025-Q1', '2025-Q2', '2026-Q1'])
  assert.deepEqual(months.map(option => option.value), ['2023-11', '2024-12', '2025-01', '2025-04', '2026-01'])
  assert.equal(days[0].value, '2023-11-02')
  assert.equal(days[days.length - 1].value, '2026-01-01')
  assert.ok(days.some(option => option.value === '2025-04-30'))
  assert.deepEqual(getDashboardPeriodOptions([], 'year').map(option => option.value), expectedYears)
  assert.deepEqual(getDashboardPeriodOptions([{ date: '2026-01-01' }], 'year').map(option => option.value), expectedYears)
  assert.deepEqual(getDashboardPeriodOptions([], 'day'), [])
  assert.equal(isWithinDashboardPeriodRange('2024-01-01', 'year', '', ''), false)
  assert.deepEqual(rows.filter(row => isWithinDashboardPeriodRange(row.date, 'day', '2020-02-04', '2020-02-04')), [
    { date: '2020-02-04' },
  ])
  assert.deepEqual(getReportPeriodRange({ mode: 'year', year: 2020 }), { from: '2020-01-01', to: '2021-01-01' })
  assert.deepEqual(rows.filter(row => isWithinDashboardPeriodRange(row.date, 'year', '2025', '2025')).map(row => row.date), [
    '2025-01-03',
    '2025-04-01',
    '2025-04-30',
  ])
  assert.deepEqual(rows.filter(row => isWithinDashboardPeriodRange(row.date, 'month', '2025-04', '2025-04')).map(row => row.date), [
    '2025-04-01',
    '2025-04-30',
  ])
  assert.deepEqual(getDashboardPeriodBounds('quarter', '2024-Q4'), {
    start: { year: 2024, month: 9, day: 1 },
    end: { year: 2024, month: 11, day: 31 },
  })
  assert.deepEqual(getDashboardPeriodBounds('day', '2025-04-30'), {
    start: { year: 2025, month: 3, day: 30 },
    end: { year: 2025, month: 3, day: 30 },
  })
})
