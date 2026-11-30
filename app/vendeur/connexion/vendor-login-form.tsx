'use client'

import { useEffect, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { createVendorBrowserClient } from '../../../lib/vendor-supabase-browser'
import { VendorSessionError, syncVendorSession } from '../../../lib/vendor-session-client'

function authErrorMessage(error: unknown) {
  const details = typeof error === 'object' && error !== null
    ? error as { code?: unknown; message?: unknown }
    : {}
  const code = typeof details.code === 'string' ? details.code.toLowerCase() : ''
  const message = typeof details.message === 'string' ? details.message.toLowerCase() : ''
  const text = `${code} ${message}`

  if (text.includes('invalid_credentials') || text.includes('invalid login credentials')) {
    return 'E-mail ou mot de passe incorrect.'
  }
  if (text.includes('email_not_confirmed') || text.includes('email not confirmed')) {
    return 'Votre e-mail n’est pas confirmé. Contactez Jalims pour vérifier votre accès vendeur.'
  }
  if (text.includes('rate limit') || text.includes('rate_limit') || text.includes('too many requests')) {
    return 'Trop de tentatives. Patientez avant de réessayer.'
  }
  return 'Connexion impossible pour le moment. Vérifiez vos informations puis réessayez.'
}

function vendorAccessError(error: unknown) {
  if (error instanceof VendorSessionError && error.status === 403) {
    return 'Ce compte ne dispose pas d’un accès vendeur actif. Contactez Jalims.'
  }
  if (error instanceof VendorSessionError && error.status && error.status >= 500) {
    return 'Le service est momentanément indisponible. Réessayez plus tard.'
  }
  if (error instanceof Error && error.message.startsWith('Connexion impossible.')) {
    return error.message
  }
  return 'La connexion à l’espace vendeur n’a pas pu être vérifiée. Réessayez.'
}

export default function VendorLoginForm({
  initialForgotPassword,
}: {
  initialForgotPassword: boolean
}) {
  const router = useRouter()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [forgotPassword, setForgotPassword] = useState(initialForgotPassword)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  useEffect(() => {
    let active = true
    const client = createVendorBrowserClient()

    async function resumeExistingSession() {
      try {
        const { data, error: sessionError } = await client.auth.getSession()
        if (sessionError || !data.session) return
        await syncVendorSession(data.session.access_token, data.session.refresh_token)
        if (!active) return
        router.replace('/vendeur')
        router.refresh()
      } catch (caughtError) {
        if (active && caughtError instanceof VendorSessionError && caughtError.status === 403) {
          setError(vendorAccessError(caughtError))
        }
      } finally {
        if (active) setLoading(false)
      }
    }

    void resumeExistingSession()
    return () => {
      active = false
    }
  }, [router])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setSuccess('')
    setLoading(true)

    const normalizedEmail = email.trim().toLowerCase()
    const client = createVendorBrowserClient()
    try {
      if (forgotPassword) {
        const { error: resetError } = await client.auth.resetPasswordForEmail(normalizedEmail, {
          redirectTo: `${window.location.origin}/vendeur/bienvenue`,
        })
        if (resetError) throw resetError
        setSuccess('Si cette adresse correspond à un compte, un lien de réinitialisation va lui être envoyé.')
        return
      }

      const { data, error: signInError } = await client.auth.signInWithPassword({
        email: normalizedEmail,
        password,
      })
      if (signInError) throw signInError
      if (!data.session) throw new Error('Session non retournée')

      try {
        await syncVendorSession(data.session.access_token, data.session.refresh_token)
      } catch (sessionError) {
        await client.auth.signOut({ scope: 'local' })
        setError(vendorAccessError(sessionError))
        return
      }

      router.replace('/vendeur')
      router.refresh()
    } catch (caughtError) {
      setError(forgotPassword
        ? 'Le lien n’a pas pu être envoyé. Vérifiez l’adresse puis réessayez.'
        : authErrorMessage(caughtError))
    } finally {
      setLoading(false)
    }
  }

  function changeMode(nextForgotPassword: boolean) {
    setForgotPassword(nextForgotPassword)
    setError('')
    setSuccess('')
  }

  return (
    <main className="vendor-welcome vendor-login">
      <section className="vendor-welcome-card vendor-login-card">
        <span className="vendor-brand">JALIMS</span>
        <p className="vendor-eyebrow">ESPACE VENDEUR</p>
        <h1>{forgotPassword ? 'Mot de passe oublié' : 'Connexion vendeur'}</h1>
        <p className="vendor-login-intro">
          {forgotPassword
            ? 'Recevez un lien sécurisé pour choisir un nouveau mot de passe.'
            : 'Connectez-vous avec les identifiants fournis par Jalims.'}
        </p>

        <form onSubmit={submit}>
          <label>
            <span>E-mail</span>
            <input
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(event) => setEmail(event.currentTarget.value)}
              disabled={loading}
            />
          </label>
          {!forgotPassword && (
            <label>
              <span>Mot de passe</span>
              <input
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(event) => setPassword(event.currentTarget.value)}
                disabled={loading}
              />
            </label>
          )}
          {error && <p className="vendor-error" role="alert">{error}</p>}
          {success && <p className="vendor-success" role="status">{success}</p>}
          <button className="vendor-primary-button" type="submit" disabled={loading}>
            {loading ? 'Vérification…' : forgotPassword ? 'Envoyer le lien' : 'Se connecter'}
          </button>
        </form>

        {forgotPassword ? (
          <button
            className="vendor-login-text-button"
            type="button"
            onClick={() => changeMode(false)}
            disabled={loading}
          >
            Retour à la connexion
          </button>
        ) : (
          <button
            className="vendor-login-text-button"
            type="button"
            onClick={() => changeMode(true)}
            disabled={loading}
          >
            Mot de passe oublié ?
          </button>
        )}
      </section>
    </main>
  )
}
