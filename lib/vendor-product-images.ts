import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import type { AdminServiceClient } from './admin-staff'
import type { PartnerAccount } from './vendor-auth'

export const VENDOR_PRODUCT_IMAGE_MAX_COUNT = 8
export const VENDOR_PRODUCT_IMAGE_MAX_SIZE = 4 * 1024 * 1024
export const VENDOR_PRODUCT_IMAGE_TICKET_TTL_SECONDS = 5 * 60
export const VENDOR_PRODUCT_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const extensionsByType: Record<(typeof VENDOR_PRODUCT_IMAGE_TYPES)[number], string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

export type VendorEditableImageProduct = {
  id: string
  status: 'draft' | 'pending' | 'published' | 'rejected'
  active: boolean
  image_url: string | null
}

export type VendorProductImageTicket = {
  productId: string
  partnerId: string
  storagePath: string
  contentType: (typeof VENDOR_PRODUCT_IMAGE_TYPES)[number]
  size: number
  expiresAt: number
}

export async function getEditableVendorImageProduct(
  supabase: AdminServiceClient,
  productId: string,
  partnerId: string,
): Promise<VendorEditableImageProduct | null> {
  const { data, error } = await supabase
    .from('products')
    .select('id, status, active, image_url')
    .eq('id', productId)
    .eq('partner_id', partnerId)
    .maybeSingle()

  if (error) throw error
  if (!data) return null
  if (data.status !== 'draft' && data.status !== 'pending' && data.status !== 'published' && data.status !== 'rejected') {
    throw new Error('vendor_product_status_invalid')
  }
  return data as VendorEditableImageProduct
}

export function isVendorImageProductModifiable(product: VendorEditableImageProduct) {
  return product.status === 'draft' || product.status === 'rejected' || product.status === 'published'
}

export function createVendorProductImageTicket(input: {
  productId: string
  partnerId: string
  fileName: string
  contentType: string
  size: number
}) {
  const contentType = input.contentType.toLowerCase()
  if (!VENDOR_PRODUCT_IMAGE_TYPES.includes(contentType as (typeof VENDOR_PRODUCT_IMAGE_TYPES)[number])) {
    return { error: 'Le format doit être JPG, PNG ou WebP.' } as const
  }
  if (!Number.isSafeInteger(input.size) || input.size < 1 || input.size > VENDOR_PRODUCT_IMAGE_MAX_SIZE) {
    return { error: 'Chaque photo doit faire 4 Mo maximum pour son envoi.' } as const
  }

  if (input.fileName.length > 255) return { error: 'Le nom du fichier est trop long.' } as const
  const originalName = input.fileName.trim().split(/[\\/]/).pop() ?? ''
  const stem = originalName.replace(/\.[^.]*$/, '')
    .replace(/[^a-zA-Z0-9._-]/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 80)
  if (!stem) return { error: 'Le nom du fichier est invalide.' } as const

  const storagePath = `${input.productId}/${randomUUID()}-${stem}.${extensionsByType[contentType as keyof typeof extensionsByType]}`
  const payload: VendorProductImageTicket = {
    productId: input.productId,
    partnerId: input.partnerId,
    storagePath,
    contentType: contentType as VendorProductImageTicket['contentType'],
    size: input.size,
    expiresAt: Math.floor(Date.now() / 1000) + VENDOR_PRODUCT_IMAGE_TICKET_TTL_SECONDS,
  }
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const signature = signTicket(encodedPayload)
  return { ticket: `${encodedPayload}.${signature}`, storagePath, expiresAt: payload.expiresAt } as const
}

export function verifyVendorProductImageTicket(
  ticket: unknown,
  productId: string,
  partnerId: string,
): VendorProductImageTicket | null {
  if (typeof ticket !== 'string' || ticket.length > 4096) return null
  const [encodedPayload, encodedSignature, ...extra] = ticket.split('.')
  if (!encodedPayload || !encodedSignature || extra.length > 0) return null

  let actualSignature: Buffer
  try {
    actualSignature = Buffer.from(encodedSignature, 'base64url')
  } catch {
    return null
  }
  const expectedSignature = Buffer.from(signTicket(encodedPayload), 'base64url')
  if (actualSignature.length !== expectedSignature.length || !timingSafeEqual(actualSignature, expectedSignature)) {
    return null
  }

  let payload: VendorProductImageTicket
  try {
    payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as VendorProductImageTicket
  } catch {
    return null
  }
  const now = Math.floor(Date.now() / 1000)
  if (
    payload.productId !== productId
    || payload.partnerId !== partnerId
    || !Number.isSafeInteger(payload.expiresAt)
    || payload.expiresAt <= now
    || payload.expiresAt > now + VENDOR_PRODUCT_IMAGE_TICKET_TTL_SECONDS
    || !uuidPattern.test(payload.productId)
    || !uuidPattern.test(payload.partnerId)
    || !isVendorProductImageStoragePath(payload.storagePath, productId)
    || !VENDOR_PRODUCT_IMAGE_TYPES.includes(payload.contentType)
    || !Number.isSafeInteger(payload.size)
    || payload.size < 1
    || payload.size > VENDOR_PRODUCT_IMAGE_MAX_SIZE
  ) {
    return null
  }
  return payload
}

export function isVendorProductImageStoragePath(path: string, productId: string) {
  if (!uuidPattern.test(productId)) return false
  const escapedProductId = productId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(
    `^${escapedProductId}/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}-[a-zA-Z0-9._-]{1,80}\\.(jpg|png|webp)$`,
    'i',
  ).test(path)
}

export function hasImageContentSignature(bytes: Uint8Array, contentType: string) {
  if (contentType === 'image/jpeg') {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  }
  if (contentType === 'image/png') {
    return bytes.length >= 8
      && bytes[0] === 0x89
      && bytes[1] === 0x50
      && bytes[2] === 0x4e
      && bytes[3] === 0x47
      && bytes[4] === 0x0d
      && bytes[5] === 0x0a
      && bytes[6] === 0x1a
      && bytes[7] === 0x0a
  }
  if (contentType === 'image/webp') {
    return bytes.length >= 12
      && bytes[0] === 0x52
      && bytes[1] === 0x49
      && bytes[2] === 0x46
      && bytes[3] === 0x46
      && bytes[8] === 0x57
      && bytes[9] === 0x45
      && bytes[10] === 0x42
      && bytes[11] === 0x50
  }
  return false
}

export async function movePublishedProductToPending(
  supabase: AdminServiceClient,
  product: VendorEditableImageProduct,
  partner: PartnerAccount,
) {
  if (product.status !== 'published' || partner.auto_publish) return null

  const { data, error } = await supabase
    .from('products')
    .update({ status: 'pending', active: false, rejection_reason: null })
    .eq('id', product.id)
    .eq('partner_id', partner.id)
    .eq('status', 'published')
    .select('id')
    .maybeSingle()

  if (error) throw error
  if (!data) throw new Error('vendor_product_status_changed')
  return { status: product.status, active: product.active }
}

export async function restorePublishedProductAfterFailedImageChange(
  supabase: AdminServiceClient,
  product: VendorEditableImageProduct,
  partnerId: string,
) {
  const { error } = await supabase
    .from('products')
    .update({ status: 'published', active: product.active })
    .eq('id', product.id)
    .eq('partner_id', partnerId)
    .eq('status', 'pending')

  if (error) throw error
}

function signTicket(encodedPayload: string) {
  const secret = process.env.VENDOR_IMAGE_UPLOAD_SECRET
  if (!secret || !/^[A-Za-z0-9_-]{43,}$/.test(secret) || Buffer.from(secret, 'base64url').length < 32) {
    throw new Error('vendor_image_ticket_secret_missing_or_invalid')
  }
  return createHmac('sha256', secret).update(`jalims-vendor-image-v1.${encodedPayload}`).digest('base64url')
}
