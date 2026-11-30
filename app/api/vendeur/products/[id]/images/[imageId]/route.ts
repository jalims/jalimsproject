import { NextResponse } from 'next/server'
import {
  normalizeProductImageOrder,
} from '../../../../../../../lib/admin-product-images'
import {
  authorizeVendorProductRequest,
  productResponseError,
} from '../../../../../../../lib/vendor-products'
import {
  getEditableVendorImageProduct,
  isVendorImageProductModifiable,
  isVendorProductImageStoragePath,
  movePublishedProductToPending,
  restorePublishedProductAfterFailedImageChange,
} from '../../../../../../../lib/vendor-product-images'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
type RouteContext = { params: Promise<{ id: string; imageId: string }> }

export async function DELETE(_request: Request, { params }: RouteContext) {
  const authorization = await authorizeVendorProductRequest()
  if ('response' in authorization) return authorization.response

  const { id, imageId } = await params
  if (!uuidPattern.test(id) || !uuidPattern.test(imageId)) {
    return productResponseError('Image introuvable.', 404)
  }

  try {
    const product = await getEditableVendorImageProduct(authorization.supabase, id, authorization.partner.id)
    if (!product) return productResponseError('Produit introuvable.', 404)
    if (!isVendorImageProductModifiable(product)) {
      return productResponseError('Un produit en attente de validation ne peut pas être modifié.', 409)
    }

    const { data: image, error: imageError } = await authorization.supabase
      .from('product_images')
      .select('id, product_id, image_url, storage_path, display_order')
      .eq('id', imageId)
      .eq('product_id', id)
      .maybeSingle()
    if (imageError) {
      console.error('[Vendor product images] Image lookup failed', imageError.message)
      return productResponseError('Impossible de vérifier cette photo.', 500)
    }
    if (!image) return productResponseError('Photo introuvable.', 404)
    if (!image.storage_path || !isVendorProductImageStoragePath(image.storage_path, id)) {
      return productResponseError('Le chemin de stockage de cette photo est invalide.', 409)
    }

    const previousState = await movePublishedProductToPending(
      authorization.supabase,
      product,
      authorization.partner,
    )
    let removedFiles: Array<{ name: string }> | null = null
    let storageRemoveError: { message: string } | null = null
    try {
      const removalResult = await authorization.supabase.storage
        .from('products')
        .remove([image.storage_path])
      removedFiles = removalResult.data
      storageRemoveError = removalResult.error
    } catch (storageError) {
      await restoreState(authorization.supabase, product, authorization.partner.id, previousState !== null)
      console.error('[Vendor product images] Storage delete failed', storageError instanceof Error ? storageError.message : 'Unknown error')
      return productResponseError('Le fichier n’a pas pu être supprimé. La photo est conservée.', 500)
    }
    if (storageRemoveError) {
      await restoreState(authorization.supabase, product, authorization.partner.id, previousState !== null)
      console.error('[Vendor product images] Storage delete failed', storageRemoveError.message)
      return productResponseError('Le fichier n’a pas pu être supprimé. La photo est conservée.', 500)
    }
    const fileWasRemoved = removedFiles?.some((file) => (
      file.name === image.storage_path
      || `${id}/${file.name}` === image.storage_path
    )) ?? false
    if (!fileWasRemoved) {
      await restoreState(authorization.supabase, product, authorization.partner.id, previousState !== null)
      console.error('[Vendor product images] Storage delete returned no matching file')
      return productResponseError('Le fichier n’a pas été supprimé. La photo est conservée.', 500)
    }

    const { error: deleteError } = await authorization.supabase
      .from('product_images')
      .delete()
      .eq('id', imageId)
      .eq('product_id', id)
    if (deleteError) {
      console.error('[Vendor product images] Gallery row delete failed', deleteError.message)
      return productResponseError('Le fichier a été supprimé, mais la photo n’a pas pu être retirée de la fiche.', 500)
    }

    const { images } = await normalizeProductImageOrder(authorization.supabase, id)
    const { data: updatedProduct, error: productError } = await authorization.supabase
      .from('products')
      .select('id, status, active, image_url')
      .eq('id', id)
      .eq('partner_id', authorization.partner.id)
      .single()
    if (productError) throw productError

    return NextResponse.json({ success: true, images, product: updatedProduct }, {
      headers: { 'Cache-Control': 'no-store' },
    })
  } catch (error) {
    console.error('[Vendor product images] Delete failed', error instanceof Error ? error.message : 'Unknown error')
    return productResponseError('La photo n’a pas pu être supprimée.', 500)
  }
}

async function restoreState(
  supabase: Parameters<typeof restorePublishedProductAfterFailedImageChange>[0],
  product: NonNullable<Awaited<ReturnType<typeof getEditableVendorImageProduct>>>,
  partnerId: string,
  shouldRestore: boolean,
) {
  if (!shouldRestore || product.status !== 'published') return
  try {
    await restorePublishedProductAfterFailedImageChange(supabase, product, partnerId)
  } catch (error) {
    console.error('[Vendor product images] Product state restoration failed', error instanceof Error ? error.message : 'Unknown error')
  }
}
