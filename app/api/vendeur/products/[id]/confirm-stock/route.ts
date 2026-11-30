import { NextResponse } from 'next/server'
import { authorizeVendorProductRequest, productResponseError } from '../../../../../../lib/vendor-products'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
type RouteContext = { params: Promise<{ id: string }> }

export async function POST(_request: Request, { params }: RouteContext) {
  const authorization = await authorizeVendorProductRequest()
  if ('response' in authorization) return authorization.response

  const { id } = await params
  if (!uuidPattern.test(id)) return productResponseError('Produit introuvable.', 404)

  try {
    const { data: currentProduct, error: lookupError } = await authorization.supabase
      .from('products')
      .select('id, status')
      .eq('id', id)
      .eq('partner_id', authorization.partner.id)
      .maybeSingle()

    if (lookupError) {
      console.error('[Vendor products] Stock confirmation lookup failed', lookupError.message)
      return productResponseError('Impossible de vérifier ce produit.', 500)
    }
    if (!currentProduct) return productResponseError('Produit introuvable.', 404)
    if (currentProduct.status === 'pending') {
      return productResponseError('Un produit en attente de validation ne peut pas être modifié.', 409)
    }

    const { data: product, error: updateError } = await authorization.supabase
      .from('products')
      .update({ stock_updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('partner_id', authorization.partner.id)
      .eq('status', currentProduct.status)
      .select('id, status, stock_updated_at')
      .maybeSingle()

    if (updateError) {
      console.error('[Vendor products] Stock confirmation failed', updateError.message)
      return productResponseError('La confirmation du stock a échoué.', 500)
    }
    if (!product) {
      return productResponseError('Le statut du produit a changé. Rechargez la page puis réessayez.', 409)
    }

    return NextResponse.json({ success: true, product }, {
      headers: { 'Cache-Control': 'no-store' },
    })
  } catch (error) {
    console.error('[Vendor products] Stock confirmation failed', error instanceof Error ? error.message : 'Unknown error')
    return productResponseError('La confirmation du stock a échoué.', 500)
  }
}
