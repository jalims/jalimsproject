import Link from 'next/link'
import { Truck } from 'lucide-react'
import { notFound } from 'next/navigation'
import { supabase } from '../../../lib/supabase'
import { hasFreshLocalStock } from '../../../lib/product-origin'
import { getDisplayedUnitPrice, normalizeAppPricingSettings } from '../../../lib/imported-product-pricing'
import ProductImageGallery from './product-image-gallery'
import ProductPurchaseControls from './product-purchase-controls'
import ProductOriginBadge from '../../ui/product-origin-badge'

type ProductPageProps = {
  params: Promise<{ id: string }>
  searchParams: Promise<{ quantity?: string }>
}

export default async function ProductPage({ params, searchParams }: ProductPageProps) {
  const { id } = await params
  const { quantity: quantityParam } = await searchParams
  const [{ data: product, error: productError }, { data: appSettingsRow }] = await Promise.all([
    supabase
      .from('products')
      .select('id, name, description, price, delivery_estimate, image_url, category, moq, stock_status, active, origin, local_stock, city, delivery_delay, stock_updated_at, import_base_price, import_base_currency, import_weight_kg, import_other_fees_fcfa')
      .eq('id', id)
      .eq('status', 'published')
      .eq('active', true)
      .maybeSingle(),
    supabase
      .from('app_settings')
      .select('transport_price_per_kg_fcfa, commission_percent, customs_percent, cny_to_fcfa_rate')
      .eq('id', 1)
      .maybeSingle(),
  ])
  const appSettings = normalizeAppPricingSettings(appSettingsRow)

  if (productError) {
    console.error('Échec du chargement de la fiche produit.', productError)
    throw new Error('La connexion est lente ou coupée.')
  }
  if (!product) notFound()
  const deliveryEstimate = product.delivery_estimate?.trim()
  const hasLocalStock = hasFreshLocalStock(product)
  const isLocalProduct = product.origin === 'local'

  const { data: productAttributes, error: attributesError } = await supabase
    .from('product_attributes')
    .select('attribute_key, attribute_values, attribute_colors, sort_order')
    .eq('product_id', id)
    .order('sort_order')
  if (attributesError) {
    console.error('Échec du chargement des attributs du produit.', attributesError)
    throw new Error('La connexion est lente ou coupée.')
  }

  const attributeKeys = (productAttributes ?? []).map((attribute) => attribute.attribute_key)
  const [{ data: definitions, error: definitionsError }, { data: variants, error: variantsError }] = await Promise.all([
    attributeKeys.length
      ? supabase.from('product_attribute_definitions').select('attribute_key, label').in('attribute_key', attributeKeys)
      : Promise.resolve({ data: [], error: null }),
    attributeKeys.length
      ? supabase.from('product_variants').select('id, attribute_values, stock, price_adjustment').eq('product_id', id).eq('active', true)
      : Promise.resolve({ data: [], error: null }),
  ])
  if (definitionsError || variantsError) {
    console.error('Échec du chargement des variantes du produit.', definitionsError ?? variantsError)
    throw new Error('La connexion est lente ou coupée.')
  }
  const labelByKey = new Map((definitions ?? []).map((definition) => [definition.attribute_key, definition.label]))
  const variantAttributes = (productAttributes ?? []).map((attribute) => ({
    key: attribute.attribute_key,
    label: labelByKey.get(attribute.attribute_key) ?? attribute.attribute_key,
    values: attribute.attribute_values as string[],
  }))
  const colorValues = ((productAttributes ?? []).find((attribute) => attribute.attribute_key === 'color')?.attribute_colors ?? {}) as Record<string, string>
  const isUnavailable = variantAttributes.length > 0
    ? !(variants ?? []).some((variant) => variant.stock === null || variant.stock > 0)
    : product.stock_status === 'out_of_stock'

  const { data: galleryImages, error: galleryError } = await supabase
    .from('product_images')
    .select('id, image_url, display_order')
    .eq('product_id', id)
    .order('display_order')
  if (galleryError) {
    console.error('Échec du chargement des images du produit.', galleryError)
    throw new Error('La connexion est lente ou coupée.')
  }

  const images = galleryImages?.length
    ? galleryImages
    : product.image_url ? [{ id: 'legacy-main', image_url: product.image_url, display_order: 0 }] : []
  const displayedUnitPrice = getDisplayedUnitPrice(product, appSettings)

  return (
    <main className="detail-page">
      <div className="detail-shell">
        <Link className="back-link" href="/">← <span>Retour au catalogue</span></Link>
        <article className="detail-layout">
          <ProductImageGallery images={images} productName={product.name} />
          <div className="detail-copy">
            <p className="eyebrow">{product.category || 'SÉLECTION JALIMS'}</p>
            <h1>{product.name}</h1>
            <ProductOriginBadge
              origin={product.origin}
              localStock={product.local_stock}
              city={product.city}
              deliveryDelay={product.delivery_delay}
              stockUpdatedAt={product.stock_updated_at}
            />
            <p className="detail-price">{Number(displayedUnitPrice).toLocaleString('fr-FR')} <span>FCFA</span></p>
            {product.origin === 'import' && deliveryEstimate && (
              <p className="product-delivery-estimate">
                <Truck aria-hidden="true" size={16} strokeWidth={1.8} />
                <span>Délai de livraison estimé : <strong>{deliveryEstimate}</strong></span>
              </p>
            )}
            <p className="detail-description">{product.description || (hasLocalStock
              ? 'Ce produit est disponible chez un partenaire local au Sénégal.'
              : isLocalProduct
                ? 'Le stock local de ce produit doit être confirmé par le vendeur.'
                : 'Commandez ce produit depuis la Chine. Jalims organise son acheminement et le dédouanement jusqu’à votre point de retrait au Sénégal.')}</p>
            <div className="product-specs">
              <span>Commande minimum</span><strong>{product.moq ?? 1} unité{(product.moq ?? 1) > 1 ? 's' : ''}</strong>
              <span>Disponibilité</span><strong>{isUnavailable ? 'Indisponible' : variantAttributes.length === 0 && product.stock_status === 'preorder' ? 'Sur commande' : 'Disponible'}</strong>
            </div>
            {product.origin === 'import' && (
              <div className="delivery-note">
                <span className="delivery-check" aria-hidden="true">✓</span>
                <span><strong>Transport et dédouanement inclus dans l’accompagnement</strong><br />Le point et les délais de retrait seront confirmés avec vous.</span>
              </div>
            )}
            <ProductPurchaseControls
              attributes={variantAttributes}
              basePrice={Number(displayedUnitPrice)}
              colorValues={colorValues}
              initialQuantity={Number(quantityParam) || product.moq || 1}
              minimumQuantity={product.moq ?? 1}
              productId={String(product.id)}
              unavailable={isUnavailable}
              variants={(variants ?? []).map((variant) => ({
                id: variant.id,
                attributeValues: variant.attribute_values as Record<string, string>,
                stock: variant.stock,
                priceAdjustment: Number(variant.price_adjustment ?? 0),
              }))}
            />
          </div>
        </article>
      </div>
    </main>
  )
}