'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { canAccessAdminPath } from '../../../lib/admin-staff-client'
import { useAdminSession } from '../admin-session-provider'
import { Badge, Button, Card, EmptyState, PageHeader, Skeleton } from '../_components'
import { requestVendorAdminApi } from '../vendor-operations-api'

type PayoutOrder = {
  order_id: string
  jalims_code: string
  product_name: string
  quantity: number
  gross_fcfa: number
  commission_fcfa: number
  net_fcfa: number
  partner_payout_due_at: string
  created_at: string
}

type PartnerPayout = {
  partnerId: string
  partnerName: string
  totalNetFcfa: number
  overdueCount: number
  orders: PayoutOrder[]
}

type RecentlyPaidOrder = {
  order_id: string
  jalims_code: string
  partner_name: string
  product_name: string
  quantity: number
  net_fcfa: number
  partner_paid_at: string
  partner_payout_reference: string | null
}

function formatDate(value: string) {
  return new Date(value).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })
}

function formatMoney(value: number) {
  return `${Number(value).toLocaleString('fr-FR')} FCFA`
}

export default function VendorPayoutsPage() {
  const { userId, role, loading: sessionLoading } = useAdminSession()
  const [partners, setPartners] = useState<PartnerPayout[]>([])
  const [paidOrders, setPaidOrders] = useState<RecentlyPaidOrder[]>([])
  const [selectedIds, setSelectedIds] = useState<Record<string, string[]>>({})
  const [references, setReferences] = useState<Record<string, string>>({})
  const [correctionOrderId, setCorrectionOrderId] = useState('')
  const [correctionReasons, setCorrectionReasons] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [busyPartnerId, setBusyPartnerId] = useState('')
  const [busyCorrectionOrderId, setBusyCorrectionOrderId] = useState('')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const allowed = canAccessAdminPath(role, '/admin/reversements')

  const loadPayouts = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const result = await requestVendorAdminApi<{
        partners: PartnerPayout[]
        paidOrders: RecentlyPaidOrder[]
      }>('/api/admin/vendor-payouts')
      setPartners(result.partners)
      setPaidOrders(result.paidOrders)
      setSelectedIds({})
      setReferences({})
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Impossible de charger les reversements.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (sessionLoading || !userId || !allowed) return
    const timer = window.setTimeout(() => void loadPayouts(), 0)
    return () => window.clearTimeout(timer)
  }, [allowed, loadPayouts, sessionLoading, userId])

  function toggleOrder(partnerId: string, orderId: string) {
    setSelectedIds((current) => {
      const selected = current[partnerId] ?? []
      const next = selected.includes(orderId)
        ? selected.filter((id) => id !== orderId)
        : selected.length < 100 ? [...selected, orderId] : selected
      return { ...current, [partnerId]: next }
    })
  }

  async function markPaid(partner: PartnerPayout) {
    const orderIds = selectedIds[partner.partnerId] ?? []
    const paymentReference = references[partner.partnerId]?.trim() ?? ''
    if (orderIds.length === 0 || paymentReference.length === 0) return
    const selectedTotal = partner.orders
      .filter((order) => orderIds.includes(order.order_id))
      .reduce((total, order) => total + Number(order.net_fcfa), 0)
    if (!window.confirm(`Vous confirmez avoir envoyé ${formatMoney(selectedTotal)} à ${partner.partnerName} ?`)) return

    setBusyPartnerId(partner.partnerId)
    setError('')
    setSuccess('')
    try {
      await requestVendorAdminApi('/api/admin/vendor-payouts', {
        method: 'POST',
        body: JSON.stringify({ partnerId: partner.partnerId, orderIds, paymentReference }),
      })
      setSuccess(`Reversement enregistré pour ${partner.partnerName}.`)
      await loadPayouts()
    } catch (markError) {
      setError(markError instanceof Error ? markError.message : 'Le reversement n’a pas pu être enregistré.')
    } finally {
      setBusyPartnerId('')
    }
  }

  async function correctPaidMarking(order: RecentlyPaidOrder) {
    const reason = correctionReasons[order.order_id]?.trim() ?? ''
    if (!reason) return
    if (!window.confirm(`Remettre la commande ${order.jalims_code} à « À reverser » ?`)) return

    setBusyCorrectionOrderId(order.order_id)
    setError('')
    setSuccess('')
    try {
      await requestVendorAdminApi('/api/admin/vendor-payouts/correct', {
        method: 'POST',
        body: JSON.stringify({ orderId: order.order_id, reason }),
      })
      setCorrectionOrderId('')
      setCorrectionReasons((current) => ({ ...current, [order.order_id]: '' }))
      setSuccess(`Le marquage payé de ${order.jalims_code} a été corrigé.`)
      await loadPayouts()
    } catch (correctionError) {
      setError(correctionError instanceof Error
        ? correctionError.message
        : 'Le marquage payé n’a pas pu être corrigé.')
    } finally {
      setBusyCorrectionOrderId('')
    }
  }

  if (sessionLoading) {
    return <main className="admin-page"><PageHeader level={1} title="Reversements" /><Skeleton variant="rect" height={180} /></main>
  }
  if (!userId || !allowed) {
    return (
      <main className="admin-page">
        <EmptyState
          title={!userId ? 'Accès réservé' : 'Accès refusé'}
          description="Cette page est réservée aux rôles propriétaire et administrateur."
          action={!userId ? <Link href="/login?next=%2Fadmin%2Freversements">Se connecter</Link> : undefined}
        />
      </main>
    )
  }

  return (
    <main className="admin-page">
      <PageHeader
        level={1}
        title="Reversements"
        description="Sélectionnez des commandes d’un même partenaire et saisissez la référence du paiement."
        actions={<Button variant="outline" onClick={() => void loadPayouts()}>Actualiser</Button>}
      />
      {error && <p className="admin-vendor-operation-error" role="alert">{error}</p>}
      {success && <p className="admin-vendor-operation-success" role="status">{success}</p>}
      {loading ? (
        <div className="admin-vendor-operation-list" aria-busy="true">
          <Skeleton variant="rect" height={220} />
          <Skeleton variant="rect" height={220} />
        </div>
      ) : (
        <>
          {partners.length === 0 ? (
            <Card><EmptyState title="Aucun reversement à effectuer" description="Les commandes confirmées apparaîtront ici." /></Card>
          ) : (
            <div className="admin-vendor-operation-list">
              {partners.map((partner) => {
                const selected = selectedIds[partner.partnerId] ?? []
                const selectedTotal = partner.orders
                  .filter((order) => selected.includes(order.order_id))
                  .reduce((total, order) => total + Number(order.net_fcfa), 0)
                return (
                  <Card key={partner.partnerId} className="admin-vendor-operation-card">
                    <div className="admin-vendor-operation-heading">
                      <div>
                        <p className="admin-vendor-operation-eyebrow">Partenaire</p>
                        <h2>{partner.partnerName}</h2>
                      </div>
                      <div className="admin-vendor-payout-total">
                        {partner.overdueCount > 0 && <Badge variant="danger">{partner.overdueCount} en retard</Badge>}
                        <strong>{formatMoney(partner.totalNetFcfa)}</strong>
                      </div>
                    </div>
                    <div className="admin-vendor-payout-orders">
                      {partner.orders.map((order) => {
                        const overdue = Date.parse(order.partner_payout_due_at) < Date.now()
                        return (
                          <label className={`admin-vendor-payout-order${overdue ? ' is-overdue' : ''}`} key={order.order_id}>
                            <input
                              type="checkbox"
                              checked={selected.includes(order.order_id)}
                              onChange={() => toggleOrder(partner.partnerId, order.order_id)}
                              disabled={busyPartnerId === partner.partnerId || (!selected.includes(order.order_id) && selected.length >= 100)}
                            />
                            <span className="admin-vendor-payout-order-copy">
                              <strong>{order.jalims_code} · {order.product_name}</strong>
                              <span>{order.quantity} unité(s) · Net {formatMoney(order.net_fcfa)}</span>
                              <span>Échéance : {formatDate(order.partner_payout_due_at)}</span>
                            </span>
                            {overdue && <Badge variant="danger">En retard</Badge>}
                          </label>
                        )
                      })}
                    </div>
                    <div className="admin-vendor-payout-controls">
                      <p className="admin-vendor-payout-selected-total">
                        Total net de la sélection <strong>{formatMoney(selectedTotal)}</strong>
                      </p>
                      <label>
                        Référence du paiement
                        <input
                          type="text"
                          maxLength={120}
                          value={references[partner.partnerId] ?? ''}
                          onChange={(event) => {
                            const value = event.currentTarget.value
                            setReferences((current) => ({
                              ...current,
                              [partner.partnerId]: value,
                            }))
                          }}
                          placeholder="Ex. virement du 30/11"
                        />
                      </label>
                      <div className="admin-vendor-operation-actions">
                        <span>{selected.length} sélectionnée(s)</span>
                        <Button
                          onClick={() => void markPaid(partner)}
                          disabled={selected.length === 0 || !references[partner.partnerId]?.trim() || busyPartnerId === partner.partnerId}
                        >
                          {busyPartnerId === partner.partnerId ? 'Enregistrement…' : 'Marquer payé'}
                        </Button>
                      </div>
                    </div>
                  </Card>
                )
              })}
            </div>
          )}

          {paidOrders.length > 0 && (
            <section className="admin-vendor-operation-list" aria-label="Marquages payés récents">
              <PageHeader
                level={2}
                title="Marquages payés récents"
                description="Les 100 derniers marquages; une correction retire le paiement enregistré et remet la commande à reverser."
              />
              {paidOrders.map((order) => (
                <Card key={order.order_id} className="admin-vendor-operation-card">
                  <div className="admin-vendor-operation-heading">
                    <div>
                      <p className="admin-vendor-operation-eyebrow">Partenaire · {order.partner_name}</p>
                      <h2>{order.jalims_code} · {order.product_name}</h2>
                    </div>
                    <Badge variant="success">Payé</Badge>
                  </div>
                  <div className="admin-vendor-paid-correction-details">
                    <span>{order.quantity} unité(s) · Net {formatMoney(order.net_fcfa)}</span>
                    <span>Marqué payé le {formatDate(order.partner_paid_at)}</span>
                    <span>Référence : {order.partner_payout_reference || '—'}</span>
                  </div>
                  {correctionOrderId === order.order_id ? (
                    <div className="admin-vendor-paid-correction-form">
                      <label>
                        Motif obligatoire
                        <textarea
                          maxLength={300}
                          rows={3}
                          value={correctionReasons[order.order_id] ?? ''}
                          onChange={(event) => {
                            const value = event.currentTarget.value
                            setCorrectionReasons((current) => ({
                              ...current,
                              [order.order_id]: value,
                            }))
                          }}
                        />
                      </label>
                      <div className="admin-vendor-operation-actions">
                        <Button
                          variant="outline"
                          onClick={() => setCorrectionOrderId('')}
                          disabled={busyCorrectionOrderId === order.order_id}
                        >
                          Annuler
                        </Button>
                        <Button
                          onClick={() => void correctPaidMarking(order)}
                          disabled={!correctionReasons[order.order_id]?.trim() || busyCorrectionOrderId === order.order_id}
                        >
                          {busyCorrectionOrderId === order.order_id ? 'Correction…' : 'Remettre à reverser'}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <Button
                      variant="outline"
                      onClick={() => setCorrectionOrderId(order.order_id)}
                      disabled={Boolean(busyCorrectionOrderId)}
                    >
                      Corriger un marquage payé
                    </Button>
                  )}
                </Card>
              ))}
            </section>
          )}
        </>
      )}
    </main>
  )
}
