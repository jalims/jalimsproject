'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { canAccessAdminPath } from '../../../lib/admin-staff-client'
import { logClientError } from '../../../lib/user-facing-errors'
import { supabase } from '../../../lib/supabase'
import { useAdminSession } from '../admin-session-provider'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  PageHeader,
  Skeleton,
  Switch,
  useToast,
} from '../_components'

type Partner = {
  id: string
  name: string
  email: string | null
  whatsapp_phone: string
  city: string
  commission_rate: number
  auto_publish: boolean
  active: boolean
  user_id: string | null
  email_confirmed: boolean
  created_at: string
}

type PartnerForm = {
  name: string
  email: string
  whatsapp_phone: string
  city: string
  commission_rate: string
  auto_publish: boolean
}

const emptyForm: PartnerForm = {
  name: '',
  email: '',
  whatsapp_phone: '',
  city: '',
  commission_rate: '10',
  auto_publish: false,
}
const internationalPhonePattern = /^[1-9][0-9]{7,14}$/

function isPartner(value: unknown): value is Partner {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const partner = value as Record<string, unknown>
  return typeof partner.id === 'string'
    && typeof partner.name === 'string'
    && (typeof partner.email === 'string' || partner.email === null)
    && typeof partner.whatsapp_phone === 'string'
    && typeof partner.city === 'string'
    && typeof partner.commission_rate === 'number'
    && typeof partner.auto_publish === 'boolean'
    && typeof partner.active === 'boolean'
    && (typeof partner.user_id === 'string' || partner.user_id === null)
    && typeof partner.email_confirmed === 'boolean'
    && typeof partner.created_at === 'string'
}

export default function AdminPartnersPage() {
  const { userId, role, loading: checking } = useAdminSession()
  const { toast } = useToast()
  const hasSession = Boolean(userId)
  const [partners, setPartners] = useState<Partner[]>([])
  const [listLoading, setListLoading] = useState(true)
  const [listError, setListError] = useState('')
  const [form, setForm] = useState(emptyForm)
  const [editingId, setEditingId] = useState('')
  const [editingActive, setEditingActive] = useState(true)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')
  const [invitationError, setInvitationError] = useState('')
  const [toggleError, setToggleError] = useState('')
  const [updatingPartnerId, setUpdatingPartnerId] = useState('')
  const [invitingPartnerId, setInvitingPartnerId] = useState('')

  const requestPartners = useCallback(async (method: 'GET' | 'POST' | 'PATCH', payload?: Record<string, unknown>) => {
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession()
    if (sessionError || !sessionData.session?.access_token) {
      if (sessionError) logClientError('Admin partners session read failed', sessionError)
      throw new Error('Votre session administrateur a expiré. Reconnectez-vous puis réessayez.')
    }

    const response = await fetch('/api/admin/partners', {
      method,
      headers: {
        Authorization: `Bearer ${sessionData.session.access_token}`,
        ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    })
    let body: unknown
    try {
      body = await response.json()
    } catch (error) {
      logClientError('Admin partners response parsing failed', error)
      throw new Error('La réponse du serveur est invalide.')
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new Error('La réponse du serveur est invalide.')
    }
    if (!response.ok) {
      const message = 'error' in body && typeof body.error === 'string' ? body.error : 'La demande a échoué.'
      throw new Error(message)
    }
    return body as Record<string, unknown>
  }, [])

  const fetchPartnerList = useCallback(async () => {
    const body = await requestPartners('GET')
    if (!Array.isArray(body.partners) || !body.partners.every(isPartner)) {
      throw new Error('La liste des partenaires reçue est invalide.')
    }
    return body.partners
  }, [requestPartners])

  const loadPartners = useCallback(async () => {
    try {
      setPartners(await fetchPartnerList())
      setListError('')
    } catch (error) {
      logClientError('Admin partner list load failed', error)
      setListError(error instanceof Error ? error.message : 'Impossible de charger les partenaires.')
    } finally {
      setListLoading(false)
    }
  }, [fetchPartnerList])

  function retryLoadPartners() {
    setListLoading(true)
    setListError('')
    void loadPartners()
  }

  useEffect(() => {
    if (checking || !hasSession || !canAccessAdminPath(role, '/admin/partenaires')) return

    let active = true
    fetchPartnerList()
      .then((partnerList) => {
        if (active) setPartners(partnerList)
      })
      .catch((error: unknown) => {
        logClientError('Admin partner list load failed', error)
        if (active) setListError(error instanceof Error ? error.message : 'Impossible de charger les partenaires.')
      })
      .finally(() => {
        if (active) setListLoading(false)
      })

    return () => {
      active = false
    }
  }, [checking, fetchPartnerList, hasSession, role])

  const editingPartner = partners.find((partner) => partner.id === editingId)

  function updatePartnerList(partner: Partner) {
    setPartners((current) => [...current.filter((item) => item.id !== partner.id), partner]
      .sort((left, right) => left.name.localeCompare(right.name)))
  }

  async function sendInvitation(partner: Partner, action: 'send' | 'copy') {
    setInvitingPartnerId(partner.id)
    setInvitationError('')
    setToggleError('')
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession()
      if (sessionError || !sessionData.session?.access_token) {
        if (sessionError) logClientError('Admin partner invitation session read failed', sessionError)
        throw new Error('Votre session administrateur a expiré. Reconnectez-vous puis réessayez.')
      }

      const response = await fetch('/api/admin/partners/invitation', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${sessionData.session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ partnerId: partner.id, action }),
      })
      let body: unknown
      try {
        body = await response.json()
      } catch {
        throw new Error('La réponse du serveur est invalide.')
      }
      if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        throw new Error('La réponse du serveur est invalide.')
      }
      if (!response.ok) {
        const message = 'error' in body && typeof body.error === 'string' ? body.error : 'L’invitation a échoué.'
        throw new Error(message)
      }

      if (action === 'copy') {
        const actionLink = 'actionLink' in body && typeof body.actionLink === 'string'
          ? body.actionLink
          : ''
        if (!actionLink) {
          const message = 'message' in body && typeof body.message === 'string' ? body.message : ''
          if (!message) throw new Error('Le lien n’a pas pu être généré.')
          toast({ title: message, variant: 'success' })
          await loadPartners()
          return
        }
        try {
          await navigator.clipboard.writeText(actionLink)
          toast({
            title: partner.email_confirmed
              ? 'Lien de réinitialisation copié'
              : 'Lien d’invitation copié',
            variant: 'success',
          })
        } catch {
          throw new Error('Le lien a été généré, mais n’a pas pu être copié. Autorisez l’accès au presse-papiers puis réessayez.')
        }
      } else {
        const message = 'message' in body && typeof body.message === 'string'
          ? body.message
          : 'Invitation envoyée par e-mail.'
        toast({ title: message, variant: 'success' })
      }
      await loadPartners()
    } catch (error) {
      logClientError('Admin partner invitation failed', error)
      const message = error instanceof Error ? error.message : 'L’invitation a échoué.'
      setInvitationError(message)
    } finally {
      setInvitingPartnerId('')
    }
  }

  async function savePartner(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaving(true)
    setFormError('')
    try {
      const body = await requestPartners(editingId ? 'PATCH' : 'POST', {
        ...(editingId ? { id: editingId, active: editingActive } : {}),
        name: form.name.trim(),
        email: form.email.trim(),
        whatsapp_phone: form.whatsapp_phone.trim(),
        city: form.city.trim(),
        commission_rate: Number(form.commission_rate),
        auto_publish: form.auto_publish,
      })
      if (!isPartner(body.partner)) throw new Error('La réponse du serveur ne contient pas le partenaire enregistré.')
      updatePartnerList(body.partner)
      setToggleError('')
      toast({
        title: editingId ? 'Partenaire modifié' : 'Partenaire ajouté',
        variant: 'success',
      })
      setEditingId('')
      setEditingActive(true)
      setForm(emptyForm)
    } catch (error) {
      logClientError('Admin partner save failed', error)
      setFormError(error instanceof Error ? error.message : 'Le partenaire n’a pas pu être enregistré.')
    } finally {
      setSaving(false)
    }
  }

  async function togglePartner(partner: Partner) {
    setToggleError('')
    setUpdatingPartnerId(partner.id)
    try {
      const body = await requestPartners('PATCH', {
        id: partner.id,
        active: !partner.active,
      })
      if (!isPartner(body.partner)) throw new Error('La réponse du serveur ne contient pas le partenaire modifié.')
      updatePartnerList(body.partner)
      toast({
        title: body.partner.active ? 'Partenaire activé' : 'Partenaire suspendu',
        variant: 'success',
      })
    } catch (error) {
      logClientError('Admin partner activation update failed', error)
      setToggleError(error instanceof Error ? error.message : 'La modification du partenaire a échoué.')
    } finally {
      setUpdatingPartnerId('')
    }
  }

  if (checking) return <main className="admin-page"><div className="admin-state">Vérification de l’accès...</div></main>
  if (!hasSession) return <main className="admin-page"><section className="admin-access-state"><h1>Accès réservé</h1><p>Connectez-vous avec un compte autorisé.</p><Link className="admin-primary-link" href="/login?next=%2Fadmin%2Fpartenaires">Se connecter</Link></section></main>
  if (!canAccessAdminPath(role, '/admin/partenaires')) {
    return (
      <main className="admin-page"><section className="admin-access-state">
        <h1>Accès refusé</h1>
        <p>Votre rôle ne permet pas d’accéder à cette page.</p>
        {role === 'order_manager' && <Link className="admin-primary-link" href="/admin/commandes">Aller aux commandes</Link>}
      </section></main>
    )
  }

  return (
    <main className="admin-page">
      <div className="admin-shell">
        <PageHeader
          title="Partenaires"
          description="Gérez les fournisseurs et leurs accès à l’espace vendeur."
          actions={!listLoading && !listError
            ? <Badge variant="info">{partners.filter((partner) => partner.active).length} actifs</Badge>
            : undefined}
        />
        <Card
          title={editingId ? 'Modifier le partenaire' : 'Ajouter un partenaire'}
          description="Renseignez les coordonnées et les paramètres de publication."
        >
          <form onSubmit={savePartner}>
            <Input
              label="Nom du partenaire"
              required
              maxLength={120}
              value={form.name}
              onChange={(event) => {
                const value = event.currentTarget.value
                setForm((current) => ({ ...current, name: value }))
              }}
              disabled={saving}
            />
            <Input
              label="E-mail"
              type="email"
              autoComplete="email"
              required
              maxLength={254}
              value={form.email}
              onChange={(event) => {
                const value = event.currentTarget.value
                setForm((current) => ({ ...current, email: value }))
              }}
              hint={editingPartner?.user_id
                ? 'Modifier cette adresse ne change pas le compte Jalims déjà lié.'
                : undefined}
              disabled={saving}
            />
            <Input
              label="Numéro WhatsApp international"
              required
              inputMode="numeric"
              maxLength={15}
              pattern={internationalPhonePattern.source}
              placeholder="221771234567"
              value={form.whatsapp_phone}
              onChange={(event) => {
                const value = event.currentTarget.value
                setForm((current) => ({ ...current, whatsapp_phone: value }))
              }}
              hint="Chiffres uniquement, avec l’indicatif pays. Ex. 221771234567."
              error={form.whatsapp_phone && !internationalPhonePattern.test(form.whatsapp_phone)
                ? 'Saisissez 8 à 15 chiffres, sans signe ni espace, en commençant par un chiffre de 1 à 9.'
                : undefined}
              disabled={saving}
            />
            <Input
              label="Ville"
              required
              maxLength={100}
              value={form.city}
              onChange={(event) => {
                const value = event.currentTarget.value
                setForm((current) => ({ ...current, city: value }))
              }}
              disabled={saving}
            />
            <Input
              label="Taux de commission (%)"
              type="number"
              min="0"
              max="100"
              step="0.01"
              required
              value={form.commission_rate}
              onChange={(event) => {
                const value = event.currentTarget.value
                setForm((current) => ({ ...current, commission_rate: value }))
              }}
              disabled={saving}
            />
            <Switch
              label="Publication directe"
              hint="Les produits soumis par ce partenaire seront publiés sans validation."
              checked={form.auto_publish}
              onCheckedChange={(auto_publish) => setForm((current) => ({ ...current, auto_publish }))}
              disabled={saving}
            />
            {editingId && (
              <Switch
                label="Partenaire actif"
                hint="Un partenaire suspendu ne peut plus accéder à son espace."
                checked={editingActive}
                onCheckedChange={setEditingActive}
                disabled={saving}
              />
            )}
            {formError && (
              <Card title="Enregistrement impossible">
                <p role="alert">{formError}</p>
              </Card>
            )}
            <Button type="submit" loading={saving}>
              {editingId ? 'Enregistrer' : 'Ajouter le partenaire'}
            </Button>
            {editingId && (
              <Button
                type="button"
                variant="outline"
                disabled={saving}
                onClick={() => {
                  setEditingId('')
                  setEditingActive(true)
                  setForm(emptyForm)
                  setFormError('')
                }}
              >
                Annuler
              </Button>
            )}
          </form>
        </Card>

        {invitationError && (
          <Card title="Invitation impossible">
            <p role="alert">{invitationError}</p>
          </Card>
        )}

        {toggleError && (
          <Card title="Modification impossible">
            <p role="alert">{toggleError}</p>
          </Card>
        )}
        {listError ? (
          <Card title="Impossible de charger les partenaires">
            <EmptyState
              title="La liste des partenaires est indisponible"
              description={listError}
              action={<Button onClick={retryLoadPartners}>Réessayer</Button>}
            />
          </Card>
        ) : listLoading ? (
          <Card title="Partenaires configurés" description="Chargement des partenaires…">
            <Skeleton variant="rect" width="100%" height={88} />
            <Skeleton variant="rect" width="100%" height={88} />
            <Skeleton variant="rect" width="100%" height={88} />
          </Card>
        ) : partners.length === 0 ? (
          <Card title="Partenaires configurés">
            <EmptyState
              title="Aucun partenaire configuré"
              description="Les partenaires ajoutés apparaîtront ici."
            />
          </Card>
        ) : (
          <Card title="Partenaires configurés" description="Liste des fournisseurs disposant d’un accès vendeur.">
            {partners.map((partner) => {
              const isActiveAccount = partner.active && partner.user_id && partner.email_confirmed
              const isInvited = partner.active && !isActiveAccount
              const status = !partner.active ? 'Suspendu' : isActiveAccount ? 'Actif' : 'Invité'
              const statusVariant = !partner.active ? 'neutral' : isActiveAccount ? 'success' : 'info'
              const isBusy = invitingPartnerId === partner.id || Boolean(updatingPartnerId)
              return (
                <Card
                  key={partner.id}
                  title={partner.name}
                  description={`${partner.email ?? 'E-mail à renseigner'} · ${partner.city} · ${partner.whatsapp_phone} · Commission ${partner.commission_rate}% · Publication directe ${partner.auto_publish ? 'oui' : 'non'}`}
                  actions={<Badge variant={statusVariant}>{status}</Badge>}
                >
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`Modifier ${partner.name}`}
                    onClick={() => {
                      setEditingId(partner.id)
                      setEditingActive(partner.active)
                      setForm({
                        name: partner.name,
                        email: partner.email ?? '',
                        whatsapp_phone: partner.whatsapp_phone,
                        city: partner.city,
                        commission_rate: String(partner.commission_rate),
                        auto_publish: partner.auto_publish,
                      })
                      setFormError('')
                    }}
                  >
                    Modifier
                  </Button>
                  {isInvited && !partner.user_id && (
                    <Button
                      size="sm"
                      disabled={!partner.active || isBusy}
                      loading={invitingPartnerId === partner.id}
                      onClick={() => void sendInvitation(partner, 'send')}
                    >
                      Inviter par e-mail
                    </Button>
                  )}
                  {isInvited && partner.user_id && (
                    <Button
                      size="sm"
                      disabled={isBusy}
                      loading={invitingPartnerId === partner.id}
                      onClick={() => void sendInvitation(partner, 'send')}
                    >
                      Renvoyer l’invitation
                    </Button>
                  )}
                  {isInvited && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={isBusy}
                      loading={invitingPartnerId === partner.id}
                      onClick={() => void sendInvitation(partner, 'copy')}
                    >
                      Copier le lien d’invitation
                    </Button>
                  )}
                  {isActiveAccount && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={isBusy}
                      loading={invitingPartnerId === partner.id}
                      onClick={() => void sendInvitation(partner, 'copy')}
                    >
                      Copier le lien de réinitialisation du mot de passe
                    </Button>
                  )}
                  <Switch
                    label={`Partenaire actif — ${partner.name}`}
                    checked={partner.active}
                    onCheckedChange={() => void togglePartner(partner)}
                    disabled={Boolean(updatingPartnerId) || Boolean(invitingPartnerId)}
                  />
                </Card>
              )
            })}
          </Card>
        )}
      </div>
    </main>
  )
}
