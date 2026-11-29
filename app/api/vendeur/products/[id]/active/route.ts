import { NextResponse } from 'next/server'
import {
  authorizeVendorProductRequest,
  isRecord,
  productResponseError,
  readJson,
} from '../../../../../../lib/vendor-products'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
type RouteContext = { params: Promise<{ id: string }> }

export async function PATCH(request: Request, { params }: RouteContext) {
  const authorization = await authorizeVendorProductRequest()
  if ('response' in authorization) return authorization.response

  const { id } = await params
  if (!uuidPattern.test(id)) return productResponseError('Produit introuvable.', 404)

  const body = await readJson(request)
  if (!isRecord(body) || Object.keys(body).length !== 1 || typeof body.active !== 'boolean') {
    return productResponseError('Indiquez uniquement si le produit doit être actif ou en pause.', 400)
  }

  try {
    const { data, error } = await authorization.supabase
      .from('products')
      .update({ active: body.active })
      .eq('id', id)
      .eq('partner_id', authorization.partner.id)
      .eq('status', 'published')
      .select('id, status, active')
      .maybeSingle()

    if (error) {
      console.error('[Vendor products] Active state update failed', error.message)
      return productResponseError('La disponibilité du produit n’a pas pu être modifiée.', 500)
    }
    if (!data) {
      const { data: product, error: lookupError } = await authorization.supabase
        .from('products')
        .select('id')
        .eq('id', id)
        .eq('partner_id', authorization.partner.id)
        .maybeSingle()
      if (lookupError) {
        console.error('[Vendor products] Active state verification failed', lookupError.message)
        return productResponseError('Impossible de vérifier ce produit.', 500)
      }
      if (!product) return productResponseError('Produit introuvable.', 404)
      return productResponseError('Seuls les produits publiés peuvent être mis en pause ou réactivés.', 409)
    }

    return NextResponse.json({ success: true, product: data }, {
      headers: { 'Cache-Control': 'no-store' },
    })
  } catch (error) {
    console.error('[Vendor products] Active state update failed', error instanceof Error ? error.message : 'Unknown error')
    return productResponseError('La disponibilité du produit n’a pas pu être modifiée.', 500)
  }
}
