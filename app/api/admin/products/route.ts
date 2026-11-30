import { NextResponse } from 'next/server'
import { ADMIN_AND_OWNER_ROLES, requireRole, type AdminServiceClient } from '../../../../lib/admin-staff'
import { countProductImages, removeStorageFiles } from '../../../../lib/admin-product-images'

type ProductInput = {
  name: string
  description: string
  price: number
  delivery_estimate: string | null
  image_url: string | null
  category: string | null
  moq: number
  stock_status: string
  featured: boolean
  active: boolean
  origin: 'local' | 'import'
  local_stock: number
  city: string | null
  delivery_delay: string | null
  partner_id: string | null
  import_base_price: number | null
  import_base_currency: 'FCFA' | 'CNY' | null
  import_weight_kg: number | null
  import_other_fees_fcfa: number
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const stockStatuses = new Set(['available', 'preorder', 'out_of_stock'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNullableText(value: unknown, maximumLength: number): value is string | null {
  return value === null || (typeof value === 'string' && value.length <= maximumLength)
}

function toNullableNumber(value: unknown) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : Number.NaN
  if (typeof value === 'string') {
    const n = Number(value)
    return Number.isFinite(n) ? n : Number.NaN
  }
  return Number.NaN
}

function validateProduct(value: unknown): ProductInput | null {
  if (!isRecord(value)) return null

  const {
    name,
    description,
    price,
    delivery_estimate,
    image_url,
    category,
    moq,
    stock_status,
    featured,
    active,
    origin,
    local_stock,
    city,
    delivery_delay,
    partner_id,
    import_base_price,
    import_base_currency,
    import_weight_kg,
    import_other_fees_fcfa,
  } = value

  if (
    typeof name !== 'string' || name.trim().length === 0 || name.trim().length > 120
    || typeof description !== 'string' || description.length > 3000
    || typeof price !== 'number' || !Number.isFinite(price) || price <= 0
    || !isNullableText(delivery_estimate, 100)
    || !isNullableText(image_url, 2048)
    || (image_url !== null && !/^https?:\/\//i.test(image_url))
    || !isNullableText(category, 100)
    || typeof moq !== 'number' || !Number.isInteger(moq) || moq < 1
    || typeof stock_status !== 'string' || !stockStatuses.has(stock_status)
    || typeof featured !== 'boolean'
    || typeof active !== 'boolean'
    || (origin !== 'local' && origin !== 'import')
  ) {
    return null
  }

  if (origin === 'local') {
    if (
      typeof local_stock !== 'number' || !Number.isInteger(local_stock) || local_stock <= 0
      || typeof city !== 'string' || city.trim().length === 0 || city.trim().length > 100
      || typeof delivery_delay !== 'string' || delivery_delay.trim().length === 0 || delivery_delay.trim().length > 100
      || typeof partner_id !== 'string' || !uuidPattern.test(partner_id)
    ) {
      return null
    }

    return {
      name: name.trim(),
      description,
      price,
      delivery_estimate,
      image_url,
      category,
      moq,
      stock_status,
      featured,
      active,
      origin,
      local_stock,
      city: city.trim(),
      delivery_delay: delivery_delay.trim(),
      partner_id,
      import_base_price: null,
      import_base_currency: null,
      import_weight_kg: null,
      import_other_fees_fcfa: 0,
    }
  }

  const basePrice = toNullableNumber(import_base_price)
  const weightKg = toNullableNumber(import_weight_kg)
  const otherFeesValue = toNullableNumber(import_other_fees_fcfa)
  const otherFees = otherFeesValue == null ? 0 : otherFeesValue
  const currency = import_base_currency === null || import_base_currency === undefined || import_base_currency === ''
    ? null
    : (import_base_currency === 'FCFA' || import_base_currency === 'CNY' ? import_base_currency : undefined)

  if (currency === undefined) return null
  if (basePrice !== null && (!Number.isFinite(basePrice) || basePrice < 0)) return null
  if (weightKg !== null && (!Number.isFinite(weightKg) || weightKg <= 0)) return null
  if (!Number.isFinite(otherFees) || otherFees < 0) return null

  const normalizedCurrency = basePrice === null ? null : (currency ?? 'FCFA')

  return {
    name: name.trim(),
    description,
    price,
    delivery_estimate,
    image_url,
    category,
    moq,
    stock_status,
    featured,
    active,
    origin,
    local_stock: 0,
    city: null,
    delivery_delay: null,
    partner_id: null,
    import_base_price: basePrice,
    import_base_currency: normalizedCurrency,
    import_weight_kg: weightKg,
    import_other_fees_fcfa: otherFees,
  }
}

async function validateActivePartner(
  supabase: AdminServiceClient,
  product: ProductInput,
) {
  if (!product.partner_id) return { valid: true, failed: false }

  const { data, error } = await supabase
    .from('partners')
    .select('id, active')
    .eq('id', product.partner_id)
    .maybeSingle()
  if (error) {
    console.error('[Admin products] Partner lookup failed', error.message)
    return { valid: false, failed: true }
  }
  return { valid: data?.active === true, failed: false }
}

async function readJson(request: Request) {
  try {
    return await request.json() as unknown
  } catch {
    return null
  }
}

function getId(value: unknown) {
  return typeof value === 'string' && uuidPattern.test(value) ? value : null
}

export async function POST(request: Request) {
  const authorization = await requireRole(request, ADMIN_AND_OWNER_ROLES, 'Admin products')
  if ('response' in authorization) return authorization.response

  const body = await readJson(request)
  if (!isRecord(body)) return NextResponse.json({ error: 'Les informations du produit sont invalides.' }, { status: 400 })
  const id = getId(body.id)
  const product = validateProduct(body.product)
  if (!id || !product) return NextResponse.json({ error: 'Vérifiez les informations du produit, son origine et son partenaire.' }, { status: 400 })

  try {
    const supabase = authorization.supabase
    const partnerValidation = await validateActivePartner(supabase, product)
    if (partnerValidation.failed) {
      return NextResponse.json({ error: 'Impossible de vérifier le partenaire sélectionné.' }, { status: 500 })
    }
    if (!partnerValidation.valid) {
      return NextResponse.json({ error: 'Choisissez un partenaire actif pour ce produit local.' }, { status: 400 })
    }
    const { error } = await supabase.from('products').insert({
      id,
      ...product,
      active: false,
      stock_updated_at: product.origin === 'local' ? new Date().toISOString() : null,
    })

    if (error) {
      console.error('[Admin products] Create failed', error.message)
      return NextResponse.json({ error: 'Le produit n’a pas pu être créé.' }, { status: 500 })
    }

    return NextResponse.json({ id }, { status: 201 })
  } catch (error) {
    console.error('[Admin products] Create failed', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json({ error: 'Le produit n’a pas pu être créé.' }, { status: 500 })
  }
}

export async function PUT(request: Request) {
  const authorization = await requireRole(request, ADMIN_AND_OWNER_ROLES, 'Admin products')
  if ('response' in authorization) return authorization.response

  const body = await readJson(request)
  if (!isRecord(body)) return NextResponse.json({ error: 'Les informations du produit sont invalides.' }, { status: 400 })
  const id = getId(body.id)
  const product = validateProduct(body.product)
  if (!id || !product) return NextResponse.json({ error: 'Vérifiez les informations du produit, son origine et son partenaire.' }, { status: 400 })

  try {
    const supabase = authorization.supabase
    const { data: currentProduct, error: currentProductError } = await supabase
      .from('products')
      .select('partner_id, origin, status, active, local_stock, stock_updated_at')
      .eq('id', id)
      .maybeSingle()
    if (currentProductError) {
      console.error('[Admin products] Existing product lookup failed', currentProductError.message)
      return NextResponse.json({ error: 'Impossible de vérifier le produit à modifier.' }, { status: 500 })
    }
    if (!currentProduct) return NextResponse.json({ error: 'Ce produit n’existe plus.' }, { status: 404 })

    const isVendorProduct = currentProduct.partner_id !== null
    const productToSave: ProductInput = isVendorProduct
      ? {
          ...product,
          partner_id: currentProduct.partner_id,
          origin: currentProduct.origin,
          active: currentProduct.active,
        }
      : product

    const partnerValidation = isVendorProduct
      ? { valid: true, failed: false }
      : await validateActivePartner(supabase, productToSave)
    if (partnerValidation.failed) {
      return NextResponse.json({ error: 'Impossible de vérifier le partenaire sélectionné.' }, { status: 500 })
    }
    if (!partnerValidation.valid) {
      return NextResponse.json({ error: 'Choisissez un partenaire actif pour ce produit local.' }, { status: 400 })
    }
    const { data, error } = await supabase
      .from('products')
      .update({
        ...productToSave,
        stock_updated_at: productToSave.origin === 'local'
          ? Number(productToSave.local_stock) !== Number(currentProduct.local_stock)
            ? new Date().toISOString()
            : currentProduct.stock_updated_at
          : null,
      })
      .eq('id', id)
      .select('id')
      .maybeSingle()

    if (error) {
      console.error('[Admin products] Update failed', error.message)
      return NextResponse.json({ error: 'Le produit n’a pas pu être modifié.' }, { status: 500 })
    }
    if (!data) return NextResponse.json({ error: 'Ce produit n’existe plus.' }, { status: 404 })

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('[Admin products] Update failed', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json({ error: 'Le produit n’a pas pu être modifié.' }, { status: 500 })
  }
}

export async function PATCH(request: Request) {
  const authorization = await requireRole(request, ADMIN_AND_OWNER_ROLES, 'Admin products')
  if ('response' in authorization) return authorization.response

  const body = await readJson(request)
  if (!isRecord(body)) return NextResponse.json({ error: 'La demande reçue est invalide.' }, { status: 400 })
  const id = getId(body.id)
  if (!id) return NextResponse.json({ error: 'Le produit demandé est invalide.' }, { status: 400 })

  let update: Record<string, unknown>
  if (body.action === 'confirm-stock') {
    if (typeof body.localStock !== 'number' || !Number.isInteger(body.localStock) || body.localStock <= 0) {
      return NextResponse.json({ error: 'La quantité en stock doit être un entier supérieur à zéro.' }, { status: 400 })
    }
    update = { local_stock: body.localStock, stock_updated_at: new Date().toISOString() }
  } else if (body.action === 'set-active' && typeof body.active === 'boolean') {
    update = { active: body.active }
  } else {
    return NextResponse.json({ error: 'La demande reçue est invalide.' }, { status: 400 })
  }

  try {
    const supabase = authorization.supabase

    if (body.action === 'set-active' && body.active === true) {
      const imageCount = await countProductImages(supabase, id)
      if (imageCount < 3) {
        await supabase.from('products').update({ active: false }).eq('id', id)
        return NextResponse.json(
          { error: 'Ajoutez au moins 3 photos avant de publier ce produit. Il reste en brouillon.' },
          { status: 400 },
        )
      }
    }

    let query = supabase.from('products').update(update).eq('id', id)
    if (body.action === 'confirm-stock') query = query.eq('origin', 'local')
    const { data, error } = await query.select('id').maybeSingle()

    if (error) {
      console.error('[Admin products] Product status update failed', error.message)
      return NextResponse.json({ error: 'La modification du produit n’a pas pu être enregistrée.' }, { status: 500 })
    }
    if (!data) return NextResponse.json({ error: 'Ce produit local n’existe plus.' }, { status: 404 })

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('[Admin products] Product status update failed', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json({ error: 'La modification du produit n’a pas pu être enregistrée.' }, { status: 500 })
  }

}

export async function DELETE(request: Request) {
  const authorization = await requireRole(request, ADMIN_AND_OWNER_ROLES, 'Admin products')
  if ('response' in authorization) return authorization.response

  const body = await readJson(request)
  const id = isRecord(body) ? getId(body.id) : null
  if (!id) return NextResponse.json({ error: 'Le produit demandé est invalide.' }, { status: 400 })

  try {
    const supabase = authorization.supabase

    const { count: orderCount, error: orderError } = await supabase
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .eq('product_id', id)
    if (orderError) {
      console.error('[Admin products] Delete reference check failed', orderError.message)
      return NextResponse.json({ error: 'Impossible de vérifier si ce produit est lié à des commandes.' }, { status: 500 })
    }

    if ((orderCount ?? 0) > 0) {
      const { error: archiveError } = await supabase.from('products').update({ active: false }).eq('id', id)
      if (archiveError) {
        console.error('[Admin products] Archive failed', archiveError.message)
        return NextResponse.json({ error: 'Le produit n’a pas pu être archivé.' }, { status: 500 })
      }
      return NextResponse.json({ success: true, archived: true })
    }

    const { data: images, error: imagesError } = await supabase
      .from('product_images')
      .select('storage_path')
      .eq('product_id', id)
    if (imagesError) {
      console.error('[Admin products] Delete image lookup failed', imagesError.message)
      return NextResponse.json({ error: 'Le produit n’a pas pu être supprimé.' }, { status: 500 })
    }

    try {
      await removeStorageFiles(supabase, (images ?? []).map((image) => image.storage_path))
    } catch (storageError) {
      console.error('[Admin products] Delete storage cleanup failed', storageError instanceof Error ? storageError.message : storageError)
    }

    const { error: costsError } = await supabase.from('product_costs').delete().eq('product_id', id)
    if (costsError) {
      console.error('[Admin products] Delete product_costs failed', costsError.message)
      return NextResponse.json({ error: 'Les coûts du produit n’ont pas pu être supprimés.' }, { status: 500 })
    }

    const { error } = await supabase.from('products').delete().eq('id', id)
    if (error) {
      console.error('[Admin products] Delete failed', error.message)
      return NextResponse.json({ error: 'Le produit n’a pas pu être supprimé.' }, { status: 500 })
    }

    return NextResponse.json({ success: true, deleted: true })
  } catch (error) {
    console.error('[Admin products] Delete failed', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json({ error: 'Le produit n’a pas pu être supprimé.' }, { status: 500 })
  }
}
