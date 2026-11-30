'use client'

import Image from 'next/image'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { isLocalStockWarning } from '../../../../lib/product-origin'
import { requestVendorApi, VendorApiError } from './api'
import type { VendorProduct } from './types'

function getStatus(product: VendorProduct) {
  if (product.status === 'draft') return { label: 'Brouillon', className: 'vendor-status-draft' }
  if (product.status === 'pending') return { label: 'En attente', className: 'vendor-status-pending' }
  if (product.status === 'rejected') return { label: 'Refusé', className: 'vendor-status-rejected' }
  return product.active
    ? { label: 'Publié', className: 'vendor-status-published' }
    : { label: 'En pause', className: 'vendor-status-paused' }
}

export default function VendorProductsPage() {
  const [products, setProducts] = useState<VendorProduct[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busyProductId, setBusyProductId] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    requestVendorApi<{ products: VendorProduct[] }>('/api/vendeur/products')
      .then((result) => {
        if (!cancelled) setProducts(result.products)
      })
      .catch((loadError: unknown) => {
        if (cancelled) return
        setError(loadError instanceof VendorApiError && loadError.status === 403
          ? 'Votre accès vendeur n’est plus actif. Reconnectez-vous.'
          : loadError instanceof Error ? loadError.message : 'Impossible de charger vos produits.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  async function toggleActive(product: VendorProduct) {
    setBusyProductId(product.id)
    setError('')
    try {
      const result = await requestVendorApi<{ product: Pick<VendorProduct, 'id' | 'active'> }>(
        `/api/vendeur/products/${product.id}/active`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ active: !product.active }),
        },
      )
      setProducts((current) => current.map((item) => item.id === product.id
        ? { ...item, active: result.product.active }
        : item))
    } catch (toggleError) {
      setError(toggleError instanceof Error ? toggleError.message : 'La disponibilité du produit n’a pas pu être modifiée.')
    } finally {
      setBusyProductId(null)
    }
  }

  async function confirmStock(product: VendorProduct) {
    setBusyProductId(product.id)
    setError('')
    try {
      const result = await requestVendorApi<{
        product: Pick<VendorProduct, 'id' | 'status' | 'stock_updated_at'>
      }>(`/api/vendeur/products/${product.id}/confirm-stock`, { method: 'POST' })
      setProducts((current) => current.map((item) => item.id === product.id
        ? { ...item, stock_updated_at: result.product.stock_updated_at }
        : item))
    } catch (confirmError) {
      setError(confirmError instanceof Error ? confirmError.message : 'La confirmation du stock a échoué.')
    } finally {
      setBusyProductId(null)
    }
  }

  return (
    <main className="vendor-main vendor-products-page">
      <div className="vendor-page-heading">
        <div>
          <p className="vendor-eyebrow">ESPACE VENDEUR</p>
          <h1>Mes produits</h1>
          <p>Gérez vos produits disponibles au Sénégal.</p>
        </div>
        <Link className="vendor-primary-button vendor-add-product" href="/vendeur/produits/nouveau">
          Ajouter un produit
        </Link>
      </div>

      {error && <p className="vendor-error" role="alert">{error}</p>}

      {loading ? (
        <p className="vendor-loading" role="status">Chargement de vos produits…</p>
      ) : products.length === 0 ? (
        <section className="vendor-empty-state">
          <h2>Pas encore de produit</h2>
          <p>Ajoutez votre premier produit pour commencer.</p>
          <Link className="vendor-primary-button" href="/vendeur/produits/nouveau">
            Ajouter un produit
          </Link>
        </section>
      ) : (
        <div className="vendor-product-list">
          {products.map((product) => {
            const status = getStatus(product)
            const needsStockConfirmation = product.local_stock > 0 && isLocalStockWarning({
              origin: 'local',
              local_stock: product.local_stock,
              stock_updated_at: product.stock_updated_at,
            })
            return (
              <article className="vendor-product-card" key={product.id}>
                <Link
                  className="vendor-product-card-link"
                  href={`/vendeur/produits/${product.id}`}
                  aria-label={`Modifier ${product.name}`}
                >
                  <div className="vendor-product-card-image">
                    {product.image_url ? (
                      <Image
                        src={product.image_url}
                        alt=""
                        width={128}
                        height={128}
                        unoptimized
                      />
                    ) : (
                      <span aria-hidden="true">Photo</span>
                    )}
                  </div>
                  <div className="vendor-product-card-details">
                    <div className="vendor-product-card-title">
                      <h2>{product.name}</h2>
                      <span className={`vendor-status ${status.className}`}>{status.label}</span>
                    </div>
                    <p className="vendor-product-price">
                      {new Intl.NumberFormat('fr-FR').format(Number(product.price))} FCFA
                    </p>
                    <p className="vendor-product-stock">Stock : {product.local_stock}</p>
                    {needsStockConfirmation && (
                      <p className="vendor-stock-warning" role="status">Stock à confirmer</p>
                    )}
                    {product.status === 'rejected' && product.rejection_reason && (
                      <p className="vendor-rejection-reason">
                        Motif : {product.rejection_reason}
                      </p>
                    )}
                  </div>
                </Link>
                {needsStockConfirmation && product.status !== 'pending' && (
                  <button
                    className="vendor-outline-button vendor-product-toggle"
                    type="button"
                    onClick={() => void confirmStock(product)}
                    disabled={busyProductId === product.id}
                  >
                    {busyProductId === product.id ? 'Confirmation…' : 'Confirmer mon stock'}
                  </button>
                )}
                {product.status === 'published' && (
                  <button
                    className="vendor-outline-button vendor-product-toggle"
                    type="button"
                    onClick={() => void toggleActive(product)}
                    disabled={busyProductId === product.id}
                  >
                    {busyProductId === product.id
                      ? 'Mise à jour…'
                      : product.active ? 'Mettre en pause' : 'Réactiver'}
                  </button>
                )}
              </article>
            )
          })}
        </div>
      )}
    </main>
  )
}
