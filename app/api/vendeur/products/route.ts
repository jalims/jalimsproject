import { NextResponse } from 'next/server'
import {
  authorizeVendorProductRequest,
  hasOnlyProductFields,
  isRecord,
  normalizeVendorProductFields,
  productResponseError,
  readJson,
} from '../../../../lib/vendor-products'

const PRODUCT_LIST_COLUMNS = 'id, name, description, category, price, moq, local_stock, city, delivery_delay, stock_status, status, rejection_reason, active, image_url, created_at, stock_updated_at'

export async function GET() {
  const authorization = await authorizeVendorProductRequest()
  if ('response' in authorization) return authorization.response

  try {
    const { data, error } = await authorization.supabase
      .from('products')
      .select(PRODUCT_LIST_COLUMNS)
      .eq('partner_id', authorization.partner.id)
      .order('created_at', { ascending: false })

    if (error) {
      console.error('[Vendor products] List failed', error.message)
      return productResponseError('Impossible de charger vos produits.', 500)
    }

    return NextResponse.json({ products: data ?? [] }, {
      headers: { 'Cache-Control': 'no-store' },
    })
  } catch (error) {
    console.error('[Vendor products] List failed', error instanceof Error ? error.message : 'Unknown error')
    return productResponseError('Impossible de charger vos produits.', 500)
  }
}

export async function POST(request: Request) {
  const authorization = await authorizeVendorProductRequest()
  if ('response' in authorization) return authorization.response

  const body = await readJson(request)
  if (!isRecord(body) || !hasOnlyProductFields(body)) {
    return productResponseError('Les informations du produit contiennent des champs non autorisés.', 400)
  }

  let normalized: Awaited<ReturnType<typeof normalizeVendorProductFields>>
  try {
    normalized = await normalizeVendorProductFields(authorization.supabase, {
      name: body.name,
      description: body.description ?? '',
      category: body.category ?? null,
      price: body.price,
      moq: body.moq ?? 1,
      local_stock: body.local_stock ?? 0,
      city: body.city ?? '',
      delivery_delay: body.delivery_delay ?? '',
      stock_status: body.stock_status ?? 'available',
    })
  } catch (error) {
    console.error('[Vendor products] Input validation failed', error instanceof Error ? error.message : 'Unknown error')
    return productResponseError('Impossible de vérifier les informations du produit.', 500)
  }
  if ('error' in normalized) return productResponseError(normalized.error, 400)

  try {
    const { data, error } = await authorization.supabase
      .from('products')
      .insert({
        ...normalized.fields,
        partner_id: authorization.partner.id,
        origin: 'local',
        status: 'draft',
        active: false,
        featured: false,
        image_url: null,
        delivery_estimate: null,
        import_base_price: null,
        import_base_currency: null,
        import_weight_kg: null,
        import_other_fees_fcfa: 0,
        stock_updated_at: new Date().toISOString(),
      })
      .select(PRODUCT_LIST_COLUMNS)
      .single()

    if (error) {
      console.error('[Vendor products] Create failed', error.message)
      return productResponseError('Le produit n’a pas pu être créé.', 500)
    }

    return NextResponse.json({ product: data }, {
      status: 201,
      headers: { 'Cache-Control': 'no-store' },
    })
  } catch (error) {
    console.error('[Vendor products] Create failed', error instanceof Error ? error.message : 'Unknown error')
    return productResponseError('Le produit n’a pas pu être créé.', 500)
  }
}
