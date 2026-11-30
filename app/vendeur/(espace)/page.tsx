'use client'

import { useContext, useEffect, useState } from 'react'
import Link from 'next/link'
import { VendorPartnerContext } from './vendor-shell'
import { requestVendorApi, VendorApiError } from './produits/api'
import type { VendorOrdersResponse, VendorPeriod } from './orders-types'

const periods: { value: VendorPeriod; label: string }[] = [
  { value: 'today', label: 'Aujourd’hui' },
  { value: '7d', label: '7 jours' },
  { value: 'month', label: 'Ce mois' },
]

function formatMoney(value: number) {
  return `${Number(value).toLocaleString('fr-FR')} FCFA`
}

export default function VendorHomePage() {
  const { name: partnerName } = useContext(VendorPartnerContext)
  const [period, setPeriod] = useState<VendorPeriod>('7d')
  const [data, setData] = useState<VendorOrdersResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    requestVendorApi<VendorOrdersResponse>(`/api/vendeur/orders?period=${period}`)
      .then((result) => {
        if (active) setData(result)
      })
      .catch((loadError: unknown) => {
        if (!active) return
        setError(loadError instanceof VendorApiError && loadError.status === 403
          ? 'Votre accès vendeur n’est plus actif. Reconnectez-vous.'
          : loadError instanceof Error ? loadError.message : 'Impossible de charger votre tableau de bord.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [period])

  function changePeriod(nextPeriod: VendorPeriod) {
    if (nextPeriod === period) return
    setLoading(true)
    setError('')
    setPeriod(nextPeriod)
  }

  return (
    <main className="vendor-home">
      <p className="vendor-eyebrow">ESPACE VENDEUR</p>
      <h1>Bonjour {partnerName}</h1>
      <p>Suivez vos ventes et vos reversements.</p>
      <div className="vendor-period-filter" role="group" aria-label="Période du tableau de bord">
        {periods.map((option) => (
          <button
            key={option.value}
            type="button"
            className={period === option.value ? 'is-active' : ''}
            aria-pressed={period === option.value}
            onClick={() => changePeriod(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
      {error && <p className="vendor-error" role="alert">{error}</p>}
      {loading ? (
        <p className="vendor-loading" role="status">Chargement de vos chiffres…</p>
      ) : data ? (
        <>
          <section className="vendor-metric-grid" aria-label="Chiffres de vente">
            <article className="vendor-metric-card"><span>Ventes</span><strong>{data.summary.sales.toLocaleString('fr-FR')}</strong></article>
            <article className="vendor-metric-card"><span>Chiffre d’affaires</span><strong>{formatMoney(data.summary.grossFcfa)}</strong></article>
            <article className="vendor-metric-card"><span>Commission Jalims</span><strong>{formatMoney(data.summary.commissionFcfa)}</strong></article>
            <article className="vendor-metric-card is-highlight"><span>Net à recevoir</span><strong>{formatMoney(data.summary.netToReceiveFcfa)}</strong></article>
          </section>
          <section className="vendor-metric-grid vendor-payout-breakdown" aria-label="État des reversements">
            <article className="vendor-metric-card"><span>En attente de livraison</span><strong>{formatMoney(data.summary.waitingDeliveryFcfa)}</strong></article>
            <article className="vendor-metric-card"><span>À reverser</span><strong>{formatMoney(data.summary.waitingPayoutFcfa)}</strong></article>
            <article className="vendor-metric-card"><span>Déjà payé</span><strong>{formatMoney(data.summary.paidFcfa)}</strong></article>
          </section>
          <section className="vendor-payout-history">
            <div className="vendor-section-heading">
              <h2>Historique des reversements</h2>
              <Link href="/vendeur/commandes">Voir mes commandes</Link>
            </div>
            {data.payoutHistory.length === 0 ? (
              <p className="vendor-muted">Aucun reversement payé sur cette période.</p>
            ) : (
              <div className="vendor-history-list">
                {data.payoutHistory.map((payout, index) => (
                  <article className="vendor-history-row" key={`${payout.paidAt}-${payout.reference}-${index}`}>
                    <div><strong>{formatMoney(payout.amountFcfa)}</strong><span>{payout.reference}</span></div>
                    <time dateTime={payout.paidAt}>
                      {new Date(payout.paidAt).toLocaleDateString('fr-FR', { dateStyle: 'medium' })}
                    </time>
                  </article>
                ))}
              </div>
            )}
          </section>
        </>
      ) : null}
      <div className="vendor-home-actions">
        <Link className="vendor-primary-button" href="/vendeur/produits">Mes produits</Link>
        <Link className="vendor-outline-button" href="/vendeur/commandes">Mes commandes</Link>
      </div>
    </main>
  )
}
