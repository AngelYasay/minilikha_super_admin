export function mapAdmin(row) {
  if (!row) return null
  return {
    id: row.id,
    firstName: row.first_name || '',
    lastName: row.last_name || '',
    email: row.email,
    phone: row.phone || '',
    avatarUrl: row.avatar_url || '',
    role: row.role || 'Super Admin',
  }
}

export function mapOrg(row) {
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    dbKey: row.db_key || row.color || 'bead',
    cover: row.cover || '',
    color: row.color || 'clay',
    status: row.status || 'Active',
    products: Number(row.products ?? 0),
    orders: Number(row.orders ?? 0),
    stock: Number(row.stock ?? 0),
    established: row.established || '',
    desc: row.description || '',
    email: row.email || '',
    phone: row.phone || '',
    address: row.address || '',
    category: row.category || '',
    currency: row.currency || 'PHP',
    tax: String(row.tax ?? '12'),
    threshold: String(row.threshold ?? '10'),
    createdAt: row.created_at || null,
  }
}

export function mapProduct(row) {
  const stock = Number(row.stock ?? 0)
  const minStock = Number(row.min_stock ?? 10)
  const rawStatus = row.status
  const status = ['In Stock', 'Low Stock', 'Out of Stock'].includes(rawStatus)
    ? rawStatus
    : (stock <= 0 ? 'Out of Stock' : stock <= minStock ? 'Low Stock' : 'In Stock')

  return {
    id: row.id,
    sku: row.sku,
    orgId: row.org_id || null,
    org: row.org_name || '',
    name: row.name,
    category: row.category || 'General',
    desc: row.description || '',
    retail: Number(row.retail ?? 0),
    cost: Number(row.cost ?? 0),
    stock,
    minStock,
    status,
    image: row.image || '',
    updatedBy: row.updated_by || '',
    updatedAt: row.updated_at || '',
  }
}

export function mapInventory(row) {
  return {
    id: row.id,
    sku: row.sku,
    orgId: row.org_id || null,
    org: row.org_name || '',
    name: row.name,
    category: row.category || 'General',
    stock: Number(row.stock ?? 0),
    reorder: Number(row.reorder ?? 10),
    unit: row.unit || 'units',
    status: row.status,
    audited: row.audited || 'Just now',
    image: row.image || '',
    updatedBy: row.updated_by || '',
    updatedAt: row.updated_at || '',
  }
}

export function mapMaterial(row) {
  return {
    id: row.id,
    sku: row.sku,
    orgId: row.org_id || null,
    org: row.org_name || '',
    name: row.name,
    category: row.category || 'Beads',
    stock: Number(row.stock ?? 0),
    reorder: Number(row.reorder ?? 10),
    unit: row.unit || 'packs',
    supplier: row.supplier || '',
    status: row.status,
    audited: row.audited || 'Just now',
    image: row.image || '',
    updatedBy: row.updated_by || '',
    updatedAt: row.updated_at || '',
  }
}

export function mapSupplier(row) {
  return {
    id: row.id,
    orgId: row.org_id,
    name: row.name,
    contactPerson: row.contact_person || '',
    email: row.email || '',
    phone: row.phone || '',
    address: row.address || '',
    notes: row.notes || '',
    sourceId: row.source_id || '',
    externalSource: row.external_source || '',
    externalId: row.external_id || '',
    syncedAt: row.synced_at || null,
    isDeleted: Boolean(row.is_deleted),
    platformOrLink: row.platform_or_link || '',
    materialFocus: row.material_focus || '',
    paymentTerms: row.payment_terms || '',
    leadTimeDays: Number(row.lead_time_days ?? 0),
    isActive: row.is_active !== false,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
  }
}

export function mapCustomer(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email || '',
    phone: row.phone || '',
    orgId: row.org_id || null,
    orgIds: Array.isArray(row.org_ids) ? row.org_ids : [],
    orgs: Array.isArray(row.orgs) ? row.orgs : [],
    orders: Number(row.orders ?? 0),
    total: Number(row.total ?? 0),
    last: row.last_order || 'Today',
    updatedBy: row.updated_by || '',
    updatedAt: row.updated_at || '',
  }
}

export function mapTransaction(row, items = []) {
  return {
    uuid: row.id,
    id: row.invoice_no,
    orgId: row.org_id || null,
    org: row.org_name || '',
    customerId: row.customer_id || null,
    customer: row.customer_name,
    product: row.product_summary,
    division: row.division || '',
    date: row.tx_date,
    items: Number(row.items_count ?? 1),
    subtotal: Number(row.subtotal ?? 0),
    taxRate: Number(row.tax_rate ?? 12),
    taxAmount: Number(row.tax_amount ?? 0),
    amount: Number(row.amount ?? 0),
    payment: row.payment_method || 'Cash',
    status: row.status,
    shippingMethod: row.shipping_method || '',
    trackingNumber: row.tracking_number || '',
    logisticsStatus: row.logistics_status || '',
    shippingAddress: row.shipping_address || '',
    shippingFee: Number(row.shipping_fee ?? 0),
    deliveryDate: row.delivery_date || '',
    deliveryNotes: row.delivery_notes || '',
    discountAmount: Number(row.discount_amount ?? 0),
    updatedBy: row.updated_by || '',
    updatedAt: row.updated_at || '',
    createdAt: row.created_at || null,
    lineItems: items.map(li => ({
      id: li.id,
      productId: li.product_id,
      name: li.product_name,
      division: li.division || '',
      qty: Number(li.qty ?? 1),
      price: Number(li.unit_price ?? 0),
      lineTotal: Number(li.line_total ?? 0),
    })),
  }
}

export function mapStaff(row) {
  return {
    id: row.id,
    staffId: row.staff_code,
    name: row.name,
    email: row.email || '',
    phone: row.phone || '',
    address: row.address || '',
    role: row.role,
    orgId: row.org_id || null,
    orgIds: Array.isArray(row.org_ids) ? row.org_ids : [],
    orgs: Array.isArray(row.orgs) ? row.orgs : [],
    status: row.status,
    employment: row.employment || 'Full-time',
    hired: row.hired || '',
    avatar: row.avatar || '',
    photo: row.photo || '',
    perms: row.perms || {},
    last: row.last_login || 'Just now',
    updatedBy: row.updated_by || '',
    updatedAt: row.updated_at || '',
  }
}

export function mapNotification(row) {
  return {
    id: row.id,
    text: row.text,
    type: row.type,
    nav: row.nav,
    refType: row.ref_type || null,
    refId: row.ref_id || null,
    refTab: row.ref_tab || null,
    unread: Boolean(row.unread),
    time: row.time_label,
    createdAt: row.created_at || null,
  }
}

export function mapActivity(row) {
  return {
    id: row.id,
    time: row.time_label,
    createdAt: row.created_at || null,
    user: row.actor,
    action: row.action,
    color: row.color || '#6b7280',
    detail: row.detail,
  }
}
