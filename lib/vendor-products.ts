import { NextResponse } from 'next/server'
import type { AdminServiceClient } from './admin-staff'
import { requirePartner, type PartnerAccount } from './vendor-auth'
import { createSupabaseAdminClient } from './supabase-admin'

export const VENDOR_PRODUCT_MAX_PRICE = 100_000_000
export const VENDOR_PRODUCT_MAX_NAME_LENGTH = 120
export const VENDOR_PRODUCT_MAX_DESCRIPTION_LENGTH = 3000
export const VENDOR_PRODUCT_MAX_CATEGORY_LENGTH = 100
export const VENDOR_PRODUCT_MAX_CITY_LENGTH = 100
export const VENDOR_PRODUCT_MAX_DELIVERY_DELAY_LENGTH = 100
export const VENDOR_STOCK_STATUSES = ['available', 'preorder', 'out_of_stock'] as const
const MAX_DATABASE_INTEGER = 2_147_483_647

export type VendorProductFields = {
  name: string
  description: string
  category: string | null
  price: number
  moq: number
  local_stock: number
  city: string
  delivery_delay: string
  stock_status: (typeof VENDOR_STOCK_STATUSES)[number]
}

export type VendorProductRecord = VendorProductFields & {
  id: string
  partner_id: string
  origin: 'local'
  status: 'draft' | 'pending' | 'published' | 'rejected'
  rejection_reason: string | null
  active: boolean
  image_url: string | null
  created_at: string
  stock_updated_at: string | null
}

export const VENDOR_PRODUCT_WRITE_FIELDS = [
  'name',
  'description',
  'category',
  'price',
  'moq',
  'local_stock',
  'city',
  'delivery_delay',
  'stock_status',
] as const

export type VendorAuthorization =
  | { partner: PartnerAccount; supabase: AdminServiceClient }
  | { response: NextResponse }

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function authorizeVendorProductRequest(): Promise<VendorAuthorization> {
  try {
    const authorization = await requirePartner()
    if ('response' in authorization) return { response: authorization.response }
    return {
      partner: authorization.partner,
      supabase: createSupabaseAdminClient(),
    }
  } catch (error) {
    console.error('[Vendor products] Authorization service failed', error instanceof Error ? error.message : 'Unknown error')
    return {
      response: NextResponse.json({ error: 'Le service vendeur est momentanément indisponible.' }, { status: 500 }),
    }
  }
}

export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json() as unknown
  } catch {
    return null
  }
}

export function hasOnlyProductFields(value: Record<string, unknown>, allowEmpty = false) {
  const allowedFields = new Set<string>(VENDOR_PRODUCT_WRITE_FIELDS)
  const keys = Object.keys(value)
  return (allowEmpty || keys.length > 0) && keys.every((key) => allowedFields.has(key))
}

export async function normalizeVendorProductFields(
  supabase: AdminServiceClient,
  value: Record<string, unknown>,
): Promise<{ fields: VendorProductFields } | { error: string }> {
  const name = typeof value.name === 'string' ? value.name.trim() : ''
  const description = typeof value.description === 'string' ? value.description.trim() : ''
  const categoryValue = value.category
  const category = categoryValue === null || categoryValue === ''
    ? null
    : typeof categoryValue === 'string' ? categoryValue.trim() || null : undefined
  const price = value.price
  const moq = value.moq
  const localStock = value.local_stock
  const city = typeof value.city === 'string' ? value.city.trim() : ''
  const deliveryDelay = typeof value.delivery_delay === 'string' ? value.delivery_delay.trim() : ''
  const stockStatus = value.stock_status

  if (!name || name.length > VENDOR_PRODUCT_MAX_NAME_LENGTH) {
    return { error: 'Le nom du produit est obligatoire et ne doit pas dépasser 120 caractères.' }
  }
  if (typeof value.description !== 'string' || description.length > VENDOR_PRODUCT_MAX_DESCRIPTION_LENGTH) {
    return { error: 'La description est invalide ou dépasse 3 000 caractères.' }
  }
  if (
    typeof price !== 'number'
    || !Number.isSafeInteger(price)
    || price <= 0
    || price > VENDOR_PRODUCT_MAX_PRICE
  ) {
    return { error: 'Le prix doit être un nombre entier entre 1 et 100 000 000 FCFA.' }
  }
  if (typeof moq !== 'number' || !Number.isSafeInteger(moq) || moq < 1 || moq > MAX_DATABASE_INTEGER) {
    return { error: 'La quantité minimale doit être un entier supérieur ou égal à 1.' }
  }
  if (
    typeof localStock !== 'number'
    || !Number.isSafeInteger(localStock)
    || localStock < 0
    || localStock > MAX_DATABASE_INTEGER
  ) {
    return { error: 'Le stock doit être un entier positif ou nul.' }
  }
  if (category === undefined || (category !== null && category.length > VENDOR_PRODUCT_MAX_CATEGORY_LENGTH)) {
    return { error: 'La catégorie sélectionnée est invalide.' }
  }
  if (city.length > VENDOR_PRODUCT_MAX_CITY_LENGTH) {
    return { error: 'La ville ne doit pas dépasser 100 caractères.' }
  }
  if (deliveryDelay.length > VENDOR_PRODUCT_MAX_DELIVERY_DELAY_LENGTH) {
    return { error: 'Le délai de livraison ne doit pas dépasser 100 caractères.' }
  }
  if (
    typeof stockStatus !== 'string'
    || !VENDOR_STOCK_STATUSES.includes(stockStatus as (typeof VENDOR_STOCK_STATUSES)[number])
  ) {
    return { error: 'La disponibilité sélectionnée est invalide.' }
  }

  if (category !== null) {
    const { data, error } = await supabase
      .from('categories')
      .select('name')
      .eq('name', category)
      .maybeSingle()
    if (error) {
      console.error('[Vendor products] Category lookup failed', error.message)
      return { error: 'Impossible de vérifier la catégorie.' }
    }
    if (!data) return { error: 'Choisissez une catégorie existante.' }
  }

  return {
    fields: {
      name,
      description,
      category,
      price,
      moq,
      local_stock: localStock,
      city,
      delivery_delay: deliveryDelay,
      stock_status: stockStatus as VendorProductFields['stock_status'],
    },
  }
}

export function hasRequiredPublicationFields(product: VendorProductFields) {
  return Boolean(
    product.name.trim()
    && product.description.trim()
    && product.category
    && product.city.trim()
    && product.delivery_delay.trim(),
  )
}

export function productResponseError(message: string, status: number) {
  return NextResponse.json({ error: message }, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  })
}
