'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { canAccessAdminPath } from '../../../lib/admin-staff-client'
import type { ProductImageRow } from '../../../lib/admin-product-images'
import ProductImageGallery from '../../products/[id]/product-image-gallery'
import ProductOriginBadge from '../../ui/product-origin-badge'
import { useAdminSession } from '../admin-session-provider'
import { useAdminDashboard } from '../admin-dashboard-context'
import { Button, EmptyState, PageHeader, Skeleton } from '../_components'
import { AdminReviewApiError, requestAdminReviewApi } from './review-api'

type ReviewProduct = {
  id: string
  name: string
  description: string
  price: number
  moq: number
  local_stock: number
  city: string | null
  delivery_delay: string | null
  stock_status: string
  category: string | null
  image_url: string | null
  origin: string
  stock_updated_at: string | null
  submitted_at: string | null
}

type ReviewPayload = {
  product: ReviewProduct
  partner: { id: string; name: string; active: boolean } | null
  images: ProductImageRow[]
}

type DecisionPayload = {
  success: true
  whatsappUrl: string | null
  whatsappError: string | null
}

function formatDate(value: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return 'Date non disponible'
  return new Date(value).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })
}

export default function PendingVendorProductDetail({ productId }: { productId: string }) {
  const { userId, role, loading: sessionLoading, error: sessionError } = useAdminSession()
  const { pendingVendorProductCount, updatePendingVendorProductCount } = useAdminDashboard()
  const [payload, setPayload] = useState<ReviewPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [decision, setDecision] = useState<'published' | 'rejected' | null>(null)
  const [whatsappUrl, setWhatsappUrl] = useState<string | null>(null)
  const [whatsappError, setWhatsappError] = useState('')

  useEffect(() => {
    if (sessionLoading || sessionError || !userId || !canAccessAdminPath(role, '/admin/produits-en-attente')) return

    let active = true
    requestAdminReviewApi<ReviewPayload>(`/api/admin/vendor-products/${encodeURIComponent(productId)}`)
      .then((result) => {
        if (active) setPayload(result)
      })
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Impossible de charger ce produit.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [productId, role, sessionError, sessionLoading, userId])

  async function submitDecision(kind: 'publish' | 'reject') {
    if (busy || decision) return
    if (kind === 'reject' && !reason.trim()) {
      setError('Le motif du refus est obligatoire.')
      return
    }
    if (kind === 'publish' && !window.confirm(`Publier « ${payload?.product.name ?? 'ce produit'} » ?`)) return

    setBusy(true)
    setError('')
    setWhatsappError('')
    try {
      const result = await requestAdminReviewApi<DecisionPayload>(
        `/api/admin/vendor-products/${encodeURIComponent(productId)}/${kind}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          ...(kind === 'reject' ? { body: JSON.stringify({ reason: reason.trim() }) } : {}),
        },
      )
      setDecision(kind === 'publish' ? 'published' : 'rejected')
      setWhatsappUrl(result.whatsappUrl)
      setWhatsappError(result.whatsappError ?? '')
      if (pendingVendorProductCount !== null) {
        updatePendingVendorProductCount(Math.max(0, pendingVendorProductCount - 1))
      }
    } catch (decisionError) {
      setError(decisionError instanceof AdminReviewApiError && decisionError.status === 409
        ? decisionError.message
        : decisionError instanceof Error ? decisionError.message : 'La décision n’a pas pu être enregistrée.')
    } finally {
      setBusy(false)
    }
  }

  if (sessionLoading) {
    return (
      <main className="admin-page">
        <PageHeader level={1} title="Examen du produit" description="Chargement de la soumission." />
        <Skeleton variant="rect" height={360} />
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
        <PageHeader level={1} title="Examen du produit" description="Chargement de la soumission." />
        <Skeleton variant="rect" height={360} />
      </main>
    )
  }

  if (!payload) {
    return (
      <main className="admin-page">
        <PageHeader level={1} title="Produit introuvable" description={error || 'Cette soumission n’est plus en attente.'} />
        <Link className="admin-review-back" href="/admin/produits-en-attente">← Retour aux produits en attente</Link>
      </main>
    )
  }

  const { product, partner, images } = payload
  const gallery = images.map(({ id, image_url }) => ({ id, image_url }))
  const hasPublished = decision === 'published'
  const hasRejected = decision === 'rejected'

  return (
    <main className="admin-page">
      <Link className="admin-review-back" href="/admin/produits-en-attente">← Produits en attente</Link>
      <PageHeader
        level={1}
        title={product.name}
        description={`Envoyé le ${formatDate(product.submitted_at)}`}
        actions={(
          <Link className="admin-review-edit-link" href={`/admin/produits/${encodeURIComponent(product.id)}`}>
            Modifier dans l’éditeur admin
          </Link>
        )}
      />

      {error && <p className="admin-review-error" role="alert">{error}</p>}
      {hasPublished && <p className="admin-review-success" role="status">Produit publié.</p>}
      {hasRejected && <p className="admin-review-success" role="status">Produit refusé.</p>}
      {whatsappError && <p className="admin-review-error" role="status">{whatsappError}</p>}
      {whatsappUrl && (
        <a className="admin-review-whatsapp" href={whatsappUrl} target="_blank" rel="noreferrer">
          Préparer le message WhatsApp au vendeur
        </a>
      )}

      <div className="admin-review-detail-layout">
        <section className="admin-review-gallery" aria-label="Photos du produit">
          <ProductImageGallery images={gallery} productName={product.name} />
          <p className="admin-review-photo-count">{images.length} photo{images.length === 1 ? '' : 's'}</p>
        </section>

        <section className="admin-review-product-copy">
          <p className="admin-review-category">{product.category || 'Produit vendeur'}</p>
          <h2>{product.name}</h2>
          <ProductOriginBadge
            origin={product.origin}
            localStock={product.local_stock}
            city={product.city}
            deliveryDelay={product.delivery_delay}
            stockUpdatedAt={product.stock_updated_at}
          />
          <p className="admin-review-detail-price">{Number(product.price).toLocaleString('fr-FR')} <span>FCFA</span></p>
          <p className="admin-review-description">{product.description || 'Aucune description renseignée.'}</p>
          <dl className="admin-review-specs">
            <div><dt>Partenaire</dt><dd>{partner?.name ?? 'Partenaire introuvable'}</dd></div>
            <div><dt>MOQ</dt><dd>{product.moq}</dd></div>
            <div><dt>Stock</dt><dd>{product.local_stock}</dd></div>
            <div><dt>Ville</dt><dd>{product.city || 'Non renseignée'}</dd></div>
            <div><dt>Délai local</dt><dd>{product.delivery_delay || 'Non renseigné'}</dd></div>
            <div>
              <dt>Disponibilité</dt>
              <dd>
                {product.stock_status === 'available'
                  ? 'Disponible'
                  : product.stock_status === 'preorder'
                    ? 'Sur commande'
                    : 'Indisponible'}
              </dd>
            </div>
            <div><dt>Photos</dt><dd>{images.length} / minimum 3</dd></div>
          </dl>
          {partner && !partner.active && (
            <p className="admin-review-error" role="alert">Ce partenaire est suspendu : le produit ne peut pas être publié.</p>
          )}
        </section>
      </div>

      {!decision && (
        <section className="admin-review-decision">
          <div className="admin-review-reject-form">
            <label htmlFor="vendor-product-rejection-reason">Motif du refus (obligatoire)</label>
            <textarea
              id="vendor-product-rejection-reason"
              maxLength={500}
              rows={3}
              value={reason}
              onChange={(event) => {
                const value = event.currentTarget.value
                setReason(value)
              }}
              placeholder="Expliquez au vendeur les corrections à apporter."
              disabled={busy}
            />
            <span>{reason.trim().length}/500 caractères</span>
          </div>
          <div className="admin-review-decision-buttons">
            <Button
              variant="outline"
              disabled={busy || !reason.trim()}
              onClick={() => void submitDecision('reject')}
            >
              {busy ? 'Enregistrement…' : 'Refuser le produit'}
            </Button>
            <Button
              disabled={busy || !partner?.active || images.length < 3}
              onClick={() => void submitDecision('publish')}
            >
              {busy ? 'Publication…' : 'Publier le produit'}
            </Button>
          </div>
          {images.length < 3 && (
            <p className="admin-review-hint">Il faut au moins 3 photos pour publier ce produit.</p>
          )}
        </section>
      )}
    </main>
  )
}
