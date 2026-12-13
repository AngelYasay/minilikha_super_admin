import { z } from 'zod'

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
})

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8),
})

export const verifyRecoverySchema = z.object({
  email: z.string().email(),
  answers: z.record(z.string(), z.string()),
})

export const resetRecoverySchema = z.object({
  email: z.string().email(),
  answers: z.record(z.string(), z.string()),
  newPassword: z.string().min(8),
})

export const orgSchema = z.object({
  name: z.string().min(1),
  code: z.string().optional(),
  dbKey: z.enum(['bead', 'crochet', 'clay']).optional(),
  cover: z.string().optional(),
  color: z.enum(['bead', 'crochet', 'clay']).optional(),
  status: z.enum(['Active', 'Inactive']).optional(),
  established: z.string().optional(),
  desc: z.string().optional(),
  email: z.string().optional(),
  phone: z.string().optional(),
  address: z.string().optional(),
  category: z.string().optional(),
  currency: z.string().optional(),
  tax: z.union([z.string(), z.number()]).optional(),
  threshold: z.union([z.string(), z.number()]).optional(),
})

export const orgUpdateSchema = orgSchema.partial()

export const productSchema = z.object({
  sku: z.string().optional(),
  org: z.string().optional(),
  orgId: z.string().optional(),
  name: z.string().min(1),
  category: z.string().optional(),
  desc: z.string().optional(),
  retail: z.union([z.string(), z.number()]).optional(),
  cost: z.union([z.string(), z.number()]).optional(),
  stock: z.union([z.string(), z.number()]).optional(),
  minStock: z.union([z.string(), z.number()]).optional(),
  image: z.string().optional(),
})

export const productUpdateSchema = productSchema.partial()

export const categorySchema = z.object({
  org: z.string().optional(),
  orgId: z.string().optional(),
  name: z.string().min(1),
})

export const inventorySchema = z.object({
  sku: z.string().optional(),
  org: z.string().optional(),
  orgId: z.string().optional(),
  name: z.string().min(1),
  category: z.string().optional(),
  stock: z.union([z.string(), z.number()]).optional(),
  reorder: z.union([z.string(), z.number()]).optional(),
  unit: z.string().optional(),
  supplier: z.string().optional(),
  audited: z.string().optional(),
  image: z.string().optional(),
})

export const inventoryUpdateSchema = inventorySchema.partial()

export const restockSchema = z.object({
  quantity: z.coerce.number().int().positive(),
})

export const customerSchema = z.object({
  name: z.string().min(1),
  email: z.string().nullish(),
  phone: z.string().nullish(),
  orgId: z.string().nullish(),
  orgIds: z.array(z.string()).nullish(),
  orgs: z.array(z.string()).nullish(),
  orders: z.coerce.number().int().min(0).optional(),
  total: z.coerce.number().min(0).optional(),
  last: z.string().nullish(),
})

export const customerUpdateSchema = customerSchema.partial()

export const transactionSchema = z.object({
  id: z.string().optional(),
  org: z.string().optional(),
  orgId: z.string().optional(),
  customer: z.string().min(1),
  division: z.string().optional(),
  date: z.string().optional(),
  payment: z.string().optional(),
  status: z.enum(['Success', 'Pending', 'Cancelled']).optional(),
  taxRate: z.coerce.number().min(0).optional(),
  lineItems: z.array(z.object({
    productId: z.union([z.string(), z.number(), z.null()]).optional(),
    name: z.string().min(1),
    division: z.string().optional(),
    qty: z.coerce.number().int().positive(),
    price: z.coerce.number().min(0),
  })).min(1),
})

export const transactionStatusSchema = z.object({
  status: z.enum(['Success', 'Pending', 'Cancelled']),
})

export const staffSchema = z.object({
  staffId: z.string().nullish(),
  name: z.string().min(1),
  email: z.string().nullish(),
  phone: z.string().nullish(),
  address: z.string().nullish(),
  role: z.enum(['Super Admin', 'Manager', 'Inventory Clerk', 'Cashier', 'Staff']).optional(),
  orgId: z.string().nullish(),
  orgIds: z.array(z.string()).nullish(),
  orgs: z.array(z.string()).nullish(),
  status: z.enum(['Active', 'Inactive']).optional(),
  employment: z.string().nullish(),
  hired: z.string().nullish(),
  avatar: z.string().nullish(),
  photo: z.string().nullish(),
  perms: z.record(z.string(), z.any()).nullish(),
})

export const staffUpdateSchema = staffSchema.partial()

const supplierFields = z.object({
  name: z.string().trim().min(1).max(200),
  contactPerson: z.string().trim().max(200).optional(),
  email: z.union([z.string().trim().email(), z.literal('')]).optional(),
  phone: z.string().trim().max(80).optional(),
  address: z.string().trim().max(500).optional(),
  notes: z.string().trim().max(2000).optional(),
})

export const supplierUpdateSchema = supplierFields.partial()

export const notificationSchema = z.object({
  text: z.string().min(1),
  type: z.enum(['info', 'success', 'warning']).optional(),
  nav: z.string().optional(),
  refType: z.string().nullish(),
  refId: z.union([z.string(), z.number()]).nullish(),
  refTab: z.string().nullish(),
  ref_type: z.string().nullish(),
  ref_id: z.union([z.string(), z.number()]).nullish(),
  ref_tab: z.string().nullish(),
})

export const profileUpdateSchema = z.object({
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  email: z.string().email().optional(),
  phone: z.string().optional(),
  avatarUrl: z.string().optional(),
})

export const securityQuestionsUpdateSchema = z.object({
  questions: z.array(z.object({
    id: z.string().min(1),
    question: z.string().trim().min(1, 'Question is required'),
    answer: z.string().trim().min(1, 'Answer is required'),
  })).min(1),
})
