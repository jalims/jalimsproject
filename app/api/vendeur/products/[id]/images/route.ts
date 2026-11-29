import { NextResponse } from 'next/server'
import {
  countProductImages,
  listProductImages,
  removeStorageFiles,
  syncPrimaryImage,
} from '../../../../../../lib/admin-product-images'
import type { AdminServiceClient } from '../../../../../../lib/admin-staff'
import {
  authorizeVendorProductRequest,
  productResponseError,
} from '../../../../../../lib/vendor-products'
import {
  getEditableVendorImageProduct,
  hasImageContentSignature,
  isVendorImageProductModifiable,
  movePublishedProductToPending,
  restorePublishedProductAfterFailedImageChange,
  verifyVendorProductImageTicket,
  VENDOR_PRODUCT_IMAGE_MAX_COUNT,
  VENDOR_PRODUCT_IMAGE_MAX_SIZE,
} from '../../../../../../lib/vendor-product-images'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
type RouteContext = { params: Promise<{ id: string }> }

export async function GET(_request: Request, { params }: RouteContext) {
  const authorization = await authorizeVendorProductRequest()
  if ('response' in authorization) return authorization.response

  const { id } = await params
  if (!uuidPattern.test(id)) return productResponseError('Produit introuvable.', 404)

  try {
    const product = await getEditableVendorImageProduct(authorization.supabase, id, authorization.partner.id)
    if (!product) return productResponseError('Produit introuvable.', 404)

    const images = await listProductImages(authorization.supabase, id)
    return NextResponse.json({ images }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    console.error('[Vendor product images] Gallery lookup failed', error instanceof Error ? error.message : 'Unknown error')
    return productResponseError('Impossible de charger les photos du produit.', 500)
  }
}

export async function POST(request: Request, { params }: RouteContext) {
  const authorization = await authorizeVendorProductRequest()
  if ('response' in authorization) return authorization.response

  const { id } = await params
  if (!uuidPattern.test(id)) return productResponseError('Produit introuvable.', 404)

  const contentLength = Number(request.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > VENDOR_PRODUCT_IMAGE_MAX_SIZE + 128 * 1024) {
    return productResponseError('Chaque photo doit faire 4 Mo maximum pour son envoi.', 413)
  }

  const uploadTicket = request.headers.get('x-vendor-upload-ticket')
  const storagePath = request.headers.get('x-vendor-storage-path')
  const contentType = request.headers.get('content-type')?.toLowerCase() ?? ''
  if (!uploadTicket || !storagePath) {
    return productResponseError('Le fichier reçu est invalide.', 400)
  }

  const ticket = verifyVendorProductImageTicket(uploadTicket, id, authorization.partner.id)
  if (!ticket || storagePath !== ticket.storagePath) {
    return productResponseError('Le lien d’envoi est invalide ou expiré. Recommencez l’envoi.', 400)
  }
  if (contentType !== ticket.contentType) {
    return productResponseError('Le fichier ne correspond pas aux informations validées.', 400)
  }

  let product: Awaited<ReturnType<typeof getEditableVendorImageProduct>>
  try {
    product = await getEditableVendorImageProduct(authorization.supabase, id, authorization.partner.id)
  } catch (error) {
    console.error('[Vendor product images] Product lookup failed', error instanceof Error ? error.message : 'Unknown error')
    return productResponseError('Impossible de vérifier ce produit.', 500)
  }
  if (!product) return productResponseError('Produit introuvable.', 404)
  if (!isVendorImageProductModifiable(product)) {
    return productResponseError('Un produit en attente de validation ne peut pas être modifié.', 409)
  }

  let bytes: Buffer
  try {
    const result = await readUploadBody(request, VENDOR_PRODUCT_IMAGE_MAX_SIZE)
    if ('error' in result) {
      return productResponseError(
        result.error === 'too_large' ? 'Chaque photo doit faire 4 Mo maximum pour son envoi.' : 'Le fichier reçu est invalide.',
        result.error === 'too_large' ? 413 : 400,
      )
    }
    bytes = result.bytes
  } catch (error) {
    console.error('[Vendor product images] Request body read failed', error instanceof Error ? error.message : 'Unknown error')
    return productResponseError('Le fichier reçu est invalide.', 400)
  }
  if (bytes.length !== ticket.size) {
    return productResponseError('Le fichier ne correspond pas aux informations validées.', 400)
  }
  if (!hasImageContentSignature(bytes, ticket.contentType)) {
    return productResponseError('Le contenu du fichier ne correspond pas à une image JPG, PNG ou WebP.', 400)
  }

  let imageCount: number
  let currentImages: Awaited<ReturnType<typeof listProductImages>>
  try {
    imageCount = await countProductImages(authorization.supabase, id)
    if (imageCount >= VENDOR_PRODUCT_IMAGE_MAX_COUNT) {
      return productResponseError('Un produit peut contenir au maximum 8 photos.', 409)
    }
    currentImages = await listProductImages(authorization.supabase, id)
  } catch (error) {
    console.error('[Vendor product images] Gallery lookup failed', error instanceof Error ? error.message : 'Unknown error')
    return productResponseError('Impossible de vérifier les photos du produit.', 500)
  }

  let previousState: Awaited<ReturnType<typeof movePublishedProductToPending>>
  try {
    previousState = await movePublishedProductToPending(authorization.supabase, product, authorization.partner)
  } catch (error) {
    console.error('[Vendor product images] Review state update failed', error instanceof Error ? error.message : 'Unknown error')
    return productResponseError('Le produit a changé d’état. Rechargez la page et réessayez.', 409)
  }

  const storage = authorization.supabase.storage.from('products')
  let uploadResult: Awaited<ReturnType<typeof storage.upload>>
  try {
    uploadResult = await storage.upload(ticket.storagePath, bytes, {
      contentType: ticket.contentType,
      cacheControl: '3600',
      upsert: false,
    })
  } catch (error) {
    console.error('[Vendor product images] Storage upload failed', error instanceof Error ? error.message : 'Unknown error')
    await restoreIfNeeded(authorization.supabase, product, authorization.partner.id, previousState !== null)
    return productResponseError('La photo n’a pas pu être envoyée. Recommencez avec un nouveau lien.', 500)
  }
  const { error: uploadError } = uploadResult
  if (uploadError) {
    console.error('[Vendor product images] Storage upload failed', uploadError.statusCode ?? 'unknown')
    await restoreIfNeeded(authorization.supabase, product, authorization.partner.id, previousState !== null)
    if (
      uploadError.status === 409
      || uploadError.statusCode === '409'
      || uploadError.statusCode === 'Duplicate'
    ) {
      return productResponseError('Ce fichier existe déjà et ne sera pas remplacé.', 409)
    }
    return productResponseError('La photo n’a pas pu être envoyée. Recommencez avec un nouveau lien.', 500)
  }

  let infoResult: Awaited<ReturnType<typeof storage.info>>
  try {
    infoResult = await storage.info(ticket.storagePath)
  } catch (error) {
    await cleanupUploadedFile(authorization.supabase, ticket.storagePath)
    await restoreIfNeeded(authorization.supabase, product, authorization.partner.id, previousState !== null)
    console.error('[Vendor product images] Stored file verification failed', error instanceof Error ? error.message : 'Unknown error')
    return productResponseError('La vérification de la photo envoyée a échoué.', 500)
  }
  const { data: storedFile, error: infoError } = infoResult
  if (
    infoError
    || !storedFile
    || storedFile.size !== ticket.size
    || storedFile.contentType !== ticket.contentType
  ) {
    await cleanupUploadedFile(authorization.supabase, ticket.storagePath)
    await restoreIfNeeded(authorization.supabase, product, authorization.partner.id, previousState !== null)
    console.error('[Vendor product images] Stored file verification failed', infoError?.statusCode ?? 'metadata_mismatch')
    return productResponseError('La vérification de la photo envoyée a échoué.', 500)
  }

  const nextOrder = Math.max(-1, ...currentImages.map((image) => image.display_order)) + 1
  const imageUrl = storage.getPublicUrl(ticket.storagePath).data.publicUrl
  let image: {
    id: string
    product_id: string
    image_url: string
    storage_path: string | null
    display_order: number
  } | null = null
  let insertError: { code?: string } | null = null
  try {
    const insertResult = await authorization.supabase
      .from('product_images')
      .insert({
        product_id: id,
        image_url: imageUrl,
        storage_path: ticket.storagePath,
        display_order: nextOrder,
      })
      .select('id, product_id, image_url, storage_path, display_order')
      .single()
    image = insertResult.data
    insertError = insertResult.error
  } catch (error) {
    const removed = await cleanupUploadedFile(authorization.supabase, ticket.storagePath)
    await restoreIfNeeded(authorization.supabase, product, authorization.partner.id, previousState !== null && removed)
    console.error('[Vendor product images] Gallery insert failed', error instanceof Error ? error.message : 'Unknown error')
    return productResponseError('La photo n’a pas pu être enregistrée.', 500)
  }

  if (insertError || !image) {
    const removed = await cleanupUploadedFile(authorization.supabase, ticket.storagePath)
    await restoreIfNeeded(authorization.supabase, product, authorization.partner.id, previousState !== null && removed)
    console.error('[Vendor product images] Gallery insert failed', insertError?.code ?? 'no_row_returned')
    return productResponseError(
      insertError?.code === '23505'
        ? 'La galerie a été modifiée en même temps. Rechargez-la et réessayez.'
        : 'La photo n’a pas pu être enregistrée.',
      insertError?.code === '23505' ? 409 : 500,
    )
  }

  try {
    const { images } = await syncPrimaryImage(authorization.supabase, id)
    const { data: updatedProduct, error: productError } = await authorization.supabase
      .from('products')
      .select('id, status, active, image_url')
      .eq('id', id)
      .eq('partner_id', authorization.partner.id)
      .single()
    if (productError) throw productError

    return NextResponse.json({ success: true, image, images, product: updatedProduct }, {
      headers: { 'Cache-Control': 'no-store' },
    })
  } catch (error) {
    console.error('[Vendor product images] Primary image sync failed', error instanceof Error ? error.message : 'Unknown error')
    return productResponseError('La photo est enregistrée, mais la fiche doit être actualisée.', 500)
  }
}

async function cleanupUploadedFile(
  supabase: AdminServiceClient,
  path: string,
) {
  try {
    await removeStorageFiles(supabase, [path])
    return true
  } catch (error) {
    console.error('[Vendor product images] Uploaded file cleanup failed', error instanceof Error ? error.message : 'Unknown error')
    return false
  }
}

async function restoreIfNeeded(
  supabase: AdminServiceClient,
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

async function readUploadBody(
  request: Request,
  maxSize: number,
): Promise<{ bytes: Buffer } | { error: 'too_large' | 'invalid' }> {
  if (!request.body) return { error: 'invalid' }
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxSize) {
        await reader.cancel()
        return { error: 'too_large' }
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return total > 0 ? { bytes: Buffer.concat(chunks, total) } : { error: 'invalid' }
}
