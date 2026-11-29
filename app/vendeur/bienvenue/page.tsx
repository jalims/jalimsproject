'use client'

import Link from 'next/link'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { createVendorBrowserClient } from '../../../lib/vendor-supabase-browser'

type WelcomeState = 'checking' | 'ready' | 'failed' | 'unavailable'
type LinkFailure = 'expired' | 'used' | 'invalid'

function classifyLinkFailure(code?: string | null, message?: string | null): LinkFailure {
  const normalizedCode = code?.toLowerCase() ?? ''
  const normalizedMessage = message?.toLowerCase() ?? ''

  if (
    normalizedCode === 'invite_not_found'
    || normalizedCode === 'flow_state_not_found'
    || /already (been )?(used|consumed)|déjà utilisé/.test(normalizedMessage)
  ) {
    return 'used'
  }
  if (
    normalizedCode === 'otp_expired'
    || normalizedCode === 'flow_state_expired'
    || normalizedCode === 'session_expired'
    || /expired|has expired|a expiré/.test(normalizedMessage)
  ) {
    return 'expired'
  }
  return 'invalid'
}

function getLinkFailureMessage(failure: LinkFailure) {
  if (failure === 'expired') return 'Ce lien a expiré. Demandez à l’administrateur de vous en envoyer un nouveau.'
  if (failure === 'used') return 'Ce lien a déjà été utilisé. Connectez-vous ou demandez un nouveau lien de réinitialisation.'
  return 'Ce lien est invalide. Vérifiez le lien reçu ou demandez-en un nouveau.'
}

function isAuthError(value: unknown): value is { code?: string; message?: string } {
  return typeof value === 'object' && value !== null
    && ('code' in value || 'message' in value)
}

export default function VendorWelcomePage() {
  const router = useRouter()
  const attempted = useRef(false)
  const [state, setState] = useState<WelcomeState>('checking')
  const [message, setMessage] = useState('')
  const [password, setPassword] = useState('')
  const [passwordConfirmation, setPasswordConfirmation] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (attempted.current) return
    attempted.current = true

    void (async () => {
      try {
        const client = createVendorBrowserClient()
        const searchParams = new URLSearchParams(window.location.search)
        const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''))
        const code = searchParams.get('code')
        const tokenHash = searchParams.get('token_hash') ?? hashParams.get('token_hash')
        const accessToken = hashParams.get('access_token')
        const refreshToken = hashParams.get('refresh_token')
        const type = searchParams.get('type') ?? hashParams.get('type')
        const queryError = searchParams.get('error_code')
          ?? hashParams.get('error_code')
          ?? searchParams.get('error')
          ?? hashParams.get('error')
        const queryErrorDescription = searchParams.get('error_description') ?? hashParams.get('error_description')

        window.history.replaceState({}, '', window.location.pathname)

        const { data: currentSession, error: sessionError } = await client.auth.getUser()
        if (!sessionError && currentSession.user) {
          const accessResponse = await fetch('/api/vendeur/access', { cache: 'no-store' })
          if (accessResponse.ok) {
            router.replace('/vendeur')
            router.refresh()
            return
          }
          if (accessResponse.status >= 500) {
            setState('unavailable')
            setMessage('Le service est momentanément indisponible. Réessayez plus tard.')
            return
          }
        }

        if (queryError) {
          setState('failed')
          setMessage(getLinkFailureMessage(classifyLinkFailure(queryError, queryErrorDescription)))
          return
        }

        let authError: unknown = null
        if (code) {
          const { error } = await client.auth.exchangeCodeForSession(code)
          authError = error
        } else if (tokenHash && (type === 'invite' || type === 'recovery')) {
          const { error } = await client.auth.verifyOtp({
            token_hash: tokenHash,
            type,
          })
          authError = error
        } else if ((type === 'invite' || type === 'recovery') && accessToken && refreshToken) {
          const { error } = await client.auth.setSession({
            access_token: accessToken,
            refresh_token: refreshToken,
          })
          authError = error
        } else {
          setState('failed')
          setMessage(getLinkFailureMessage('invalid'))
          return
        }

        if (authError) {
          const failure = isAuthError(authError)
            ? classifyLinkFailure(authError.code, authError.message)
            : 'invalid'
          setState('failed')
          setMessage(getLinkFailureMessage(failure))
          return
        }

        const { data: userData, error: userError } = await client.auth.getUser()
        if (userError || !userData.user) {
          setState('failed')
          setMessage(getLinkFailureMessage('invalid'))
          return
        }

        const response = await fetch('/api/vendeur/access', { cache: 'no-store' })
        if (response.status === 403) {
          setState('failed')
          setMessage('Accès refusé. Contactez Jalims pour vérifier votre accès vendeur.')
          return
        }
        if (!response.ok) {
          setState('unavailable')
          setMessage('Le service est momentanément indisponible. Réessayez plus tard.')
          return
        }

        setState('ready')
      } catch {
        setState('unavailable')
        setMessage('Le service est momentanément indisponible. Réessayez plus tard.')
      }
    })()
  }, [router])

  async function setNewPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setMessage('')
    if (password.length < 8) {
      setMessage('Choisissez un mot de passe d’au moins 8 caractères.')
      return
    }
    if (password !== passwordConfirmation) {
      setMessage('Les mots de passe ne correspondent pas.')
      return
    }

    setSaving(true)
    try {
      const { error } = await createVendorBrowserClient().auth.updateUser({ password })
      if (error) {
        setMessage('Le mot de passe n’a pas pu être enregistré. Réessayez.')
        return
      }
      router.replace('/vendeur')
      router.refresh()
    } catch {
      setMessage('Le mot de passe n’a pas pu être enregistré. Réessayez.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <main className="vendor-welcome">
      <section className="vendor-welcome-card">
        <span className="vendor-brand">JALIMS</span>
        <p className="vendor-eyebrow">ESPACE VENDEUR</p>
        <h1>Bienvenue</h1>
        {state === 'checking' && <p role="status">Vérification de votre lien sécurisé…</p>}
        {state === 'ready' && (
          <form onSubmit={setNewPassword}>
            <p>Choisissez le mot de passe de votre compte vendeur.</p>
            <label>
              <span>Nouveau mot de passe</span>
              <input
                type="password"
                autoComplete="new-password"
                minLength={8}
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                disabled={saving}
              />
            </label>
            <label>
              <span>Confirmer le mot de passe</span>
              <input
                type="password"
                autoComplete="new-password"
                minLength={8}
                required
                value={passwordConfirmation}
                onChange={(event) => setPasswordConfirmation(event.target.value)}
                disabled={saving}
              />
            </label>
            {message && <p className="vendor-error" role="alert">{message}</p>}
            <button type="submit" className="vendor-primary-button" disabled={saving}>
              {saving ? 'Enregistrement…' : 'Enregistrer mon mot de passe'}
            </button>
          </form>
        )}
        {state === 'failed' && (
          <>
            <p className="vendor-error" role="alert">{message}</p>
            <div className="vendor-welcome-actions">
              <Link className="vendor-primary-button" href="/login?next=%2Fvendeur">Se connecter</Link>
              <Link className="vendor-secondary-link" href="/login?next=%2Fvendeur&forgot=1">Mot de passe oublié</Link>
            </div>
          </>
        )}
        {state === 'unavailable' && (
          <p className="vendor-error" role="alert">{message}</p>
        )}
      </section>
    </main>
  )
}
