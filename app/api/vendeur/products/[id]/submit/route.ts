import { NextResponse } from 'next/server'
import {
  authorizeVendorProductRequest,
  hasRequiredPublicationFields,
  productResponseError,
} from '../../../../../../lib/vendor-products'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const PRODUCT_SELECT_COLUMNS = 'id, name, status, active, rejection_reason'
type RouteContext = { params: Promise<{ id: string }> }

export async function POST(_request: Request, { params }: RouteContext) {
  const authorization = await authorizeVendorProductRequest()
  if ('response' in authorization) return authorization.response

  const { id } = await params
  if (!uuidPattern.test(id)) return productResponseError('Produit introuvable.', 404)

  try {
    const { data: product, error: productError } = await authorization.supabase
      .from('products')
      .select('id, name, description, category, price, moq, local_stock, city, delivery_delay, stock_status, status')
      .eq('id', id)
      .eq('partner_id', authorization.partner.id)
      .maybeSingle()

    if (productError) {
      console.error('[Vendor products] Submission lookup failed', productError.message)
      return productResponseError('Impossible de vérifier ce produit.', 500)
    }
    if (!product) return productResponseError('Produit introuvable.', 404)
    if (product.status !== 'draft' && product.status !== 'rejected') {
      return productResponseError('Seuls les brouillons et les produits refusés peuvent être envoyés.', 409)
    }
    if (!hasRequiredPublicationFields(product)) {
      return productResponseError('Complétez le nom, la description, la catégorie, la ville et le délai de livraison.', 400)
    }

    const { count, error: imageError } = await authorization.supabase
      .from('product_images')
      .select('id', { count: 'exact', head: true })
      .eq('product_id', id)
    if (imageError) {
      console.error('[Vendor products] Submission photo count failed', imageError.message)
      return productResponseError('Impossible de vérifier les photos du produit.', 500)
    }
    if ((count ?? 0) < 3) {
      return productResponseError('Ajoutez au moins 3 photos avant d’envoyer le produit pour validation.', 400)
    }

    const autoPublish = authorization.partner.auto_publish
    const nextStatus = autoPublish ? 'published' : 'pending'
    const { data, error } = await authorization.supabase
      .from('products')
      .update({
        status: nextStatus,
        active: autoPublish,
        rejection_reason: null,
        submitted_at: new Date().toISOString(),
      })
      .eq('id', id)
      .eq('partner_id', authorization.partner.id)
      .in('status', ['draft', 'rejected'])
      .select(PRODUCT_SELECT_COLUMNS)
      .maybeSingle()

    if (error) {
      console.error('[Vendor products] Submission failed', error.message)
      return productResponseError('Le produit n’a pas pu être envoyé.', 500)
    }
    if (!data) return productResponseError('Le statut du produit a changé. Rechargez la page puis réessayez.', 409)

    return NextResponse.json({
      success: true,
      product: data,
      message: autoPublish
        ? 'Votre produit a été publié.'
        : 'Votre produit a été envoyé pour validation.',
    }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    console.error('[Vendor products] Submission failed', error instanceof Error ? error.message : 'Unknown error')
    return productResponseError('Le produit n’a pas pu être envoyé.', 500)
  }
}
