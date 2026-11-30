import { NextResponse } from 'next/server'
import { countProductImages } from '../../../../../../../lib/admin-product-images'
import {
  authorizeVendorProductRequest,
  isRecord,
  productResponseError,
  readJson,
} from '../../../../../../../lib/vendor-products'
import {
  createVendorProductImageTicket,
  getEditableVendorImageProduct,
  isVendorImageProductModifiable,
  VENDOR_PRODUCT_IMAGE_MAX_COUNT,
} from '../../../../../../../lib/vendor-product-images'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
type RouteContext = { params: Promise<{ id: string }> }

export async function POST(request: Request, { params }: RouteContext) {
  const authorization = await authorizeVendorProductRequest()
  if ('response' in authorization) return authorization.response

  const { id } = await params
  if (!uuidPattern.test(id)) return productResponseError('Produit introuvable.', 404)

  const body = await readJson(request)
  if (
    !isRecord(body)
    || Object.keys(body).length !== 3
    || typeof body.fileName !== 'string'
    || typeof body.contentType !== 'string'
    || typeof body.size !== 'number'
  ) {
    return productResponseError('Les informations de la photo sont invalides.', 400)
  }

  try {
    const product = await getEditableVendorImageProduct(authorization.supabase, id, authorization.partner.id)
    if (!product) return productResponseError('Produit introuvable.', 404)
    if (!isVendorImageProductModifiable(product)) {
      return productResponseError('Un produit en attente de validation ne peut pas être modifié.', 409)
    }

    const imageCount = await countProductImages(authorization.supabase, id)
    if (imageCount >= VENDOR_PRODUCT_IMAGE_MAX_COUNT) {
      return productResponseError('Un produit peut contenir au maximum 8 photos.', 409)
    }

    const result = createVendorProductImageTicket({
      productId: id,
      partnerId: authorization.partner.id,
      fileName: body.fileName,
      contentType: body.contentType,
      size: body.size,
    })
    if ('error' in result && typeof result.error === 'string') {
      return productResponseError(result.error, 400)
    }

    return NextResponse.json({
      uploadUrl: `/api/vendeur/products/${id}/images`,
      uploadTicket: result.ticket,
      storagePath: result.storagePath,
      expiresAt: result.expiresAt,
    }, {
      headers: { 'Cache-Control': 'no-store' },
    })
  } catch (error) {
    console.error('[Vendor product images] Upload ticket failed', error instanceof Error ? error.message : 'Unknown error')
    return productResponseError('La préparation de l’envoi de la photo a échoué.', 500)
  }
}
