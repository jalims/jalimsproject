'use client'

import { useCallback, useEffect, useState } from 'react'
import { requestVendorApi, VendorApiError } from '../produits/api'
import type { VendorOrder, VendorOrdersResponse } from '../orders-types'

function formatMoney(value: number) {
  return `${Number(value).toLocaleString('fr-FR')} FCFA`
}

function formatDate(value: string) {
  return new Date(value).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })
}

function getDeliveryStatus(order: VendorOrder) {
  if (order.partner_payout_status === 'paid') return 'Reversement payé'
  if (order.partner_payout_status === 'to_pay') return 'À reverser'
  if (order.delivery_confirmed_at) return 'Livraison confirmée'
  if (order.partner_marked_delivered_at) return 'En attente de confirmation Jalims'
  return 'À livrer'
}

export default function VendorOrdersPage() {
  const [data, setData] = useState<VendorOrdersResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busyOrderId, setBusyOrderId] = useState('')

  const loadOrders = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      setData(await requestVendorApi<VendorOrdersResponse>('/api/vendeur/orders?period=all'))
    } catch (loadError) {
      setError(loadError instanceof VendorApiError && loadError.status === 403
        ? 'Votre accès vendeur n’est plus actif. Reconnectez-vous.'
        : loadError instanceof Error ? loadError.message : 'Impossible de charger vos commandes.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => void loadOrders(), 0)
    return () => window.clearTimeout(timer)
  }, [loadOrders])

  async function markDelivered(order: VendorOrder) {
    setBusyOrderId(order.order_id)
    setError('')
    try {
      await requestVendorApi(`/api/vendeur/orders/${order.order_id}/delivered`, { method: 'POST' })
      await loadOrders()
    } catch (markError) {
      setError(markError instanceof Error ? markError.message : 'La livraison n’a pas pu être marquée.')
    } finally {
      setBusyOrderId('')
    }
  }

  return (
    <main className="vendor-main vendor-orders-page">
      <div className="vendor-page-heading">
        <div>
          <p className="vendor-eyebrow">ESPACE VENDEUR</p>
          <h1>Mes commandes</h1>
          <p>Les commandes affichées ont été payées par le client.</p>
        </div>
        <button className="vendor-outline-button" type="button" onClick={() => void loadOrders()} disabled={loading}>
          Actualiser
        </button>
      </div>
      {error && <p className="vendor-error" role="alert">{error}</p>}
      {loading ? (
        <p className="vendor-loading" role="status">Chargement de vos commandes…</p>
      ) : !data || data.orders.length === 0 ? (
        <section className="vendor-empty-state">
          <h2>Aucune commande payée</h2>
          <p>Les nouvelles commandes apparaîtront ici après le paiement du client.</p>
        </section>
      ) : (
        <div className="vendor-order-list">
          {data.orders.map((order) => {
            const canMarkDelivered = !order.partner_marked_delivered_at
              && !order.delivery_confirmed_at
              && order.partner_payout_status === null
            return (
              <article className="vendor-order-card" key={order.order_id}>
                <div className="vendor-order-heading">
                  <div>
                    <p className="vendor-order-code">{order.jalims_code}</p>
                    <h2>{order.product_name}</h2>
                  </div>
                  <span className={`vendor-order-state${order.partner_payout_status === 'paid' ? ' is-paid' : ''}`}>
                    {getDeliveryStatus(order)}
                  </span>
                </div>
                <dl className="vendor-order-details">
                  <div><dt>Quantité</dt><dd>{order.quantity}</dd></div>
                  <div><dt>Montant de la commande</dt><dd>{formatMoney(order.gross_fcfa)}</dd></div>
                  <div><dt>Net vendeur</dt><dd>{formatMoney(order.net_fcfa)}</dd></div>
                  <div><dt>Client</dt><dd>{order.customer_name || 'Non renseigné'}</dd></div>
                  <div><dt>Téléphone</dt><dd><a href={`tel:${order.customer_phone}`}>{order.customer_phone || 'Non renseigné'}</a></dd></div>
                  <div><dt>Région</dt><dd>{order.delivery_region || 'Non renseignée'}</dd></div>
                  <div><dt>Quartier</dt><dd>{order.delivery_neighborhood || 'Non renseigné'}</dd></div>
                  <div><dt>Date</dt><dd>{formatDate(order.created_at)}</dd></div>
                </dl>
                {order.partner_payout_status === 'to_pay' && order.partner_payout_due_at && (
                  <p className="vendor-muted">
                    Échéance de reversement : {formatDate(order.partner_payout_due_at)}
                  </p>
                )}
                {order.partner_payout_status === 'paid' && (
                  <p className="vendor-muted">
                    Payé le {order.partner_paid_at ? formatDate(order.partner_paid_at) : '—'}
                    {order.partner_payout_reference ? ` · Référence ${order.partner_payout_reference}` : ''}
                  </p>
                )}
                {canMarkDelivered && (
                  <button
                    className="vendor-primary-button"
                    type="button"
                    onClick={() => void markDelivered(order)}
                    disabled={busyOrderId === order.order_id}
                  >
                    {busyOrderId === order.order_id ? 'Enregistrement…' : 'Marquer livré'}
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
