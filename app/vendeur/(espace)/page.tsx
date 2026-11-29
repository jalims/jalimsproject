'use client'

import { useContext } from 'react'
import Link from 'next/link'
import { VendorPartnerContext } from './vendor-shell'

export default function VendorHomePage() {
  const { name: partnerName } = useContext(VendorPartnerContext)

  return (
    <main className="vendor-home">
      <p className="vendor-eyebrow">ESPACE VENDEUR</p>
      <h1>Bonjour {partnerName}</h1>
      <p>Votre espace vendeur est prêt.</p>
      <Link className="vendor-primary-button vendor-home-link" href="/vendeur/produits">
        Mes produits
      </Link>
    </main>
  )
}
