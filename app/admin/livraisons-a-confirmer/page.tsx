'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { canAccessAdminPath } from '../../../lib/admin-staff-client'
import { useAdminSession } from '../admin-session-provider'
import { Badge, Button, Card, EmptyState, PageHeader, Skeleton } from '../_components'
import { requestVendorAdminApi } from '../vendor-operations-api'

type DeliveryOrder = {
  order_id: string
  jalims_code: string
  partner_id: string
  partner_name: string
  product_name: string
  quantity: number
  gross_fcfa: number
  net_fcfa: number
  created_at: string
  partner_marked_delivered_at: string
}

type DeliveryList = { orders: DeliveryOrder[]; count: number }

function formatDate(value: string) {
  return new Date(value).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })
}

function formatMoney(value: number) {
  return `${Number(value).toLocaleString('fr-FR')} FCFA`
}

export default function VendorDeliveriesPage() {
  const { userId, role, loading: sessionLoading } = useAdminSession()
  const [orders, setOrders] = useState<DeliveryOrder[]>([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const allowed = canAccessAdminPath(role, '/admin/livraisons-a-confirmer')

  const loadOrders = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const result = await requestVendorAdminApi<DeliveryList>('/api/admin/vendor-deliveries')
      setOrders(result.orders)
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Impossible de charger les livraisons.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (sessionLoading || !userId || !allowed) return
    const timer = window.setTimeout(() => void loadOrders(), 0)
    return () => window.clearTimeout(timer)
  }, [allowed, loadOrders, sessionLoading, userId])

  async function confirmDelivery(order: DeliveryOrder) {
    if (!window.confirm(`Confirmer la livraison de ${order.jalims_code} ?`)) return
    setBusyId(order.order_id)
    setError('')
    setSuccess('')
    try {
      await requestVendorAdminApi(`/api/admin/vendor-deliveries/${order.order_id}/confirm`, { method: 'POST' })
      setSuccess(`Livraison de ${order.jalims_code} confirmée.`)
      await loadOrders()
    } catch (confirmError) {
      setError(confirmError instanceof Error ? confirmError.message : 'La livraison n’a pas pu être confirmée.')
    } finally {
      setBusyId('')
    }
  }

  if (sessionLoading) {
    return <main className="admin-page"><PageHeader level={1} title="Livraisons à confirmer" /><Skeleton variant="rect" height={180} /></main>
  }
  if (!userId || !allowed) {
    return (
      <main className="admin-page">
        <EmptyState
          title={!userId ? 'Accès réservé' : 'Accès refusé'}
          description="Cette page est réservée aux rôles propriétaire et administrateur."
          action={!userId ? <Link href="/login?next=%2Fadmin%2Flivraisons-a-confirmer">Se connecter</Link> : undefined}
        />
      </main>
    )
  }

  return (
    <main className="admin-page">
      <PageHeader
        level={1}
        title="Livraisons à confirmer"
        description="Commandes payées que le vendeur a déclarées livrées."
        actions={<Button variant="outline" onClick={() => void loadOrders()}>Actualiser</Button>}
      />
      {error && <p className="admin-vendor-operation-error" role="alert">{error}</p>}
      {success && <p className="admin-vendor-operation-success" role="status">{success}</p>}
      {loading ? (
        <div className="admin-vendor-operation-list" aria-busy="true">
          <Skeleton variant="rect" height={150} />
          <Skeleton variant="rect" height={150} />
        </div>
      ) : orders.length === 0 ? (
        <Card><EmptyState title="Aucune livraison à confirmer" description="Les livraisons signalées par les vendeurs apparaîtront ici." /></Card>
      ) : (
        <div className="admin-vendor-operation-list">
          {orders.map((order) => (
            <Card key={order.order_id} className="admin-vendor-operation-card">
              <div className="admin-vendor-operation-heading">
                <div>
                  <p className="admin-vendor-operation-eyebrow">Commande {order.jalims_code}</p>
                  <h2>{order.product_name}</h2>
                </div>
                <Badge variant="warning">À confirmer</Badge>
              </div>
              <dl className="admin-vendor-operation-details">
                <div><dt>Partenaire</dt><dd>{order.partner_name}</dd></div>
                <div><dt>Quantité</dt><dd>{order.quantity}</dd></div>
                <div><dt>Montant net</dt><dd>{formatMoney(order.net_fcfa)}</dd></div>
                <div><dt>Déclarée livrée</dt><dd>{formatDate(order.partner_marked_delivered_at)}</dd></div>
                <div><dt>Commande créée</dt><dd>{formatDate(order.created_at)}</dd></div>
              </dl>
              <div className="admin-vendor-operation-actions">
                <Button
                  onClick={() => void confirmDelivery(order)}
                  disabled={busyId === order.order_id}
                >
                  {busyId === order.order_id ? 'Confirmation…' : 'Confirmer la livraison'}
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}
    </main>
  )
}
