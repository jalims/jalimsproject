'use client'

import Image from 'next/image'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { canAccessAdminPath } from '../../../lib/admin-staff-client'
import { useAdminSession } from '../admin-session-provider'
import { useAdminDashboard } from '../admin-dashboard-context'
import { EmptyState, PageHeader, Skeleton } from '../_components'
import { requestAdminReviewApi } from './review-api'

type PendingProduct = {
  id: string
  name: string
  price: number
  moq: number
  local_stock: number
  city: string | null
  image_url: string | null
  submitted_at: string | null
  partner: { id: string; name: string; active: boolean } | null
}

function formatDate(value: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return 'Date non disponible'
  return new Date(value).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })
}

export default function PendingVendorProductsPage() {
  const { userId, role, loading: sessionLoading, error: sessionError } = useAdminSession()
  const { updatePendingVendorProductCount } = useAdminDashboard()
  const [products, setProducts] = useState<PendingProduct[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    if (sessionLoading || sessionError || !userId || !canAccessAdminPath(role, '/admin/produits-en-attente')) return

    let active = true
    requestAdminReviewApi<{ products: PendingProduct[]; count: number }>('/api/admin/vendor-products')
      .then((result) => {
        if (!active) return
        setProducts(result.products)
        updatePendingVendorProductCount(result.count)
      })
      .catch((loadError: unknown) => {
        if (!active) return
        setError(loadError instanceof Error ? loadError.message : 'Impossible de charger les produits en attente.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [role, sessionError, sessionLoading, updatePendingVendorProductCount, userId])

  if (sessionLoading) {
    return (
      <main className="admin-page">
        <PageHeader level={1} title="Produits en attente" description="Chargement des produits vendeurs à examiner." />
        <section className="admin-review-list" aria-busy="true">
          {[0, 1, 2].map((item) => <Skeleton key={item} variant="rect" height={150} />)}
        </section>
      </main>
    )
  }

  if (sessionError || !userId || !canAccessAdminPath(role, '/admin/produits-en-attente')) {
    return (
      <main className="admin-page">
        <EmptyState
          title={sessionError ? 'Accès indisponible' : 'Accès réservé'}
          description={sessionError ?? 'Cette section est réservée aux propriétaires et administrateurs.'}
        />
      </main>
    )
  }

  if (loading) {
    return (
      <main className="admin-page">
        <PageHeader level={1} title="Produits en attente" description="Chargement des produits vendeurs à examiner." />
        <section className="admin-review-list" aria-busy="true">
          {[0, 1, 2].map((item) => <Skeleton key={item} variant="rect" height={150} />)}
        </section>
      </main>
    )
  }

  return (
    <main className="admin-page">
      <PageHeader
        level={1}
        title="Produits en attente"
        description={`${products.length} produit${products.length === 1 ? '' : 's'} à examiner.`}
      />
      {error && <p className="admin-review-error" role="alert">{error}</p>}
      {products.length === 0 ? (
        <EmptyState title="Aucun produit en attente" description="Les nouvelles soumissions des vendeurs apparaîtront ici." />
      ) : (
        <section className="admin-review-list" aria-label="Produits en attente de validation">
          {products.map((product) => (
            <article className="admin-review-card" key={product.id}>
              <Link className="admin-review-card-link" href={`/admin/produits-en-attente/${product.id}`}>
                <div className="admin-review-image">
                  {product.image_url
                    ? <Image src={product.image_url} alt="" width={128} height={128} unoptimized />
                    : <span aria-hidden="true">Pas de photo</span>}
                </div>
                <div className="admin-review-summary">
                  <div className="admin-review-card-heading">
                    <h2>{product.name}</h2>
                    <span className="admin-review-status">En attente</span>
                  </div>
                  <p className="admin-review-partner">
                    Partenaire : <strong>{product.partner?.name ?? 'Partenaire introuvable'}</strong>
                    {product.partner && !product.partner.active && <span className="admin-review-suspended">Suspendu</span>}
                  </p>
                  <p className="admin-review-price">{Number(product.price).toLocaleString('fr-FR')} FCFA</p>
                  <p className="admin-review-meta">
                    MOQ {product.moq} · Stock {product.local_stock} · {product.city?.trim() || 'Ville non renseignée'}
                  </p>
                  <p className="admin-review-date">Envoyé le {formatDate(product.submitted_at)}</p>
                </div>
              </Link>
              <Link className="admin-review-open" href={`/admin/produits-en-attente/${product.id}`}>
                Examiner le produit
              </Link>
            </article>
          ))}
        </section>
      )}
    </main>
  )
}
