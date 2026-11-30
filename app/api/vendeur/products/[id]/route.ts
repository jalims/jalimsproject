import { NextResponse } from 'next/server'
import {
  authorizeVendorProductRequest,
  hasOnlyProductFields,
  isRecord,
  normalizeVendorProductFields,
  productResponseError,
  readJson,
} from '../../../../../lib/vendor-products'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const PRODUCT_SELECT_COLUMNS = 'id, name, description, category, price, moq, local_stock, city, delivery_delay, stock_status, status, rejection_reason, active, image_url, created_at, stock_updated_at'
const CRITICAL_FIELDS = ['name', 'price', 'category', 'city', 'delivery_delay'] as const

type RouteContext = { params: Promise<{ id: string }> }

export async function GET(_request: Request, { params }: RouteContext) {
  const authorization = await authorizeVendorProductRequest()
  if ('response' in authorization) return authorization.response

  const { id } = await params
  if (!uuidPattern.test(id)) return productResponseError('Produit introuvable.', 404)

  try {
    const { data, error } = await authorization.supabase
      .from('products')
      .select(PRODUCT_SELECT_COLUMNS)
      .eq('id', id)
      .eq('partner_id', authorization.partner.id)
      .maybeSingle()

    if (error) {
      console.error('[Vendor products] Detail lookup failed', error.message)
      return productResponseError('Impossible de charger ce produit.', 500)
    }
    if (!data) return productResponseError('Produit introuvable.', 404)

    return NextResponse.json({ product: data }, {
      headers: { 'Cache-Control': 'no-store' },
    })
  } catch (error) {
    console.error('[Vendor products] Detail lookup failed', error instanceof Error ? error.message : 'Unknown error')
    return productResponseError('Impossible de charger ce produit.', 500)
  }
}

export async function PUT(request: Request, { params }: RouteContext) {
  const authorization = await authorizeVendorProductRequest()
  if ('response' in authorization) return authorization.response

  const { id } = await params
  if (!uuidPattern.test(id)) return productResponseError('Produit introuvable.', 404)

  const body = await readJson(request)
  if (!isRecord(body) || !hasOnlyProductFields(body)) {
    return productResponseError('Les informations du produit contiennent des champs non autorisés.', 400)
  }

  try {
    const { data: currentProduct, error: lookupError } = await authorization.supabase
      .from('products')
      .select('id, name, description, category, price, moq, local_stock, city, delivery_delay, stock_status, status, active')
      .eq('id', id)
      .eq('partner_id', authorization.partner.id)
      .maybeSingle()

    if (lookupError) {
      console.error('[Vendor products] Edit lookup failed', lookupError.message)
      return productResponseError('Impossible de vérifier ce produit.', 500)
    }
    if (!currentProduct) return productResponseError('Produit introuvable.', 404)
    if (currentProduct.status === 'pending') {
      return productResponseError('Un produit en attente de validation ne peut pas être modifié.', 409)
    }

    let normalized: Awaited<ReturnType<typeof normalizeVendorProductFields>>
    try {
      normalized = await normalizeVendorProductFields(authorization.supabase, {
        name: body.name ?? currentProduct.name,
        description: body.description ?? currentProduct.description,
        category: body.category === undefined ? currentProduct.category : body.category,
        price: body.price ?? Number(currentProduct.price),
        moq: body.moq ?? currentProduct.moq,
        local_stock: body.local_stock ?? currentProduct.local_stock,
        city: body.city ?? currentProduct.city,
        delivery_delay: body.delivery_delay ?? currentProduct.delivery_delay,
        stock_status: body.stock_status ?? currentProduct.stock_status,
      })
    } catch (error) {
      console.error('[Vendor products] Input validation failed', error instanceof Error ? error.message : 'Unknown error')
      return productResponseError('Impossible de vérifier les informations du produit.', 500)
    }
    if ('error' in normalized) return productResponseError(normalized.error, 400)

    const changes: Record<string, unknown> = {}
    for (const [field, value] of Object.entries(normalized.fields)) {
      if (value !== currentProduct[field as keyof typeof currentProduct]) changes[field] = value
    }
    if (Object.keys(changes).length === 0) {
      return NextResponse.json({ success: true, product: currentProduct, requires_validation: false }, {
        headers: { 'Cache-Control': 'no-store' },
      })
    }

    if ('local_stock' in changes) changes.stock_updated_at = new Date().toISOString()

    const requiresValidation = currentProduct.status === 'published'
      && CRITICAL_FIELDS.some((field) => field in changes)
      && !authorization.partner.auto_publish
    if (requiresValidation) {
      changes.status = 'pending'
      changes.active = false
    }

    const { data, error } = await authorization.supabase
      .from('products')
      .update(changes)
      .eq('id', id)
      .eq('partner_id', authorization.partner.id)
      .eq('status', currentProduct.status)
      .select(PRODUCT_SELECT_COLUMNS)
      .maybeSingle()

    if (error) {
      console.error('[Vendor products] Edit failed', error.message)
      return productResponseError('Le produit n’a pas pu être modifié.', 500)
    }
    if (!data) return productResponseError('Le statut du produit a changé. Rechargez la page puis réessayez.', 409)

    return NextResponse.json({
      success: true,
      product: data,
      requires_validation: requiresValidation,
    }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    console.error('[Vendor products] Edit failed', error instanceof Error ? error.message : 'Unknown error')
    return productResponseError('Le produit n’a pas pu être modifié.', 500)
  }
}
