'use client'

import { useContext } from 'react'
import { VendorPartnerNameContext } from './vendor-shell'

export default function VendorHomePage() {
  const partnerName = useContext(VendorPartnerNameContext)

  return (
    <main className="vendor-home">
      <p className="vendor-eyebrow">ESPACE VENDEUR</p>
      <h1>Bonjour {partnerName}</h1>
      <p>Votre espace vendeur est prêt.</p>
    </main>
  )
}
