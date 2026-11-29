'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { useRouter } from 'next/navigation'
import { hasJalimsAdminAccess } from '../../lib/admin-access'
import { getAuthErrorMessage } from '../../lib/user-facing-errors'

async function syncVendorSession(accessToken: string, refreshToken: string) {
  const response = await fetch('/api/auth/vendor-session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ access_token: accessToken, refresh_token: refreshToken }),
  })
  let responseBody: unknown
  try {
    responseBody = await response.json()
  } catch {
    throw new Error('La connexion à l’espace vendeur n’a pas pu être vérifiée.')
  }
  if (!response.ok) {
    const message = typeof responseBody === 'object'
      && responseBody !== null
      && 'error' in responseBody
      && typeof responseBody.error === 'string'
      ? responseBody.error
      : 'Accès refusé.'
    throw new Error(message)
  }
}

export default function Login() {
  const [fullName, setFullName] = useState('')
  const [phone, setPhone] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [isSignUp, setIsSignUp] = useState(false)
  const [forgotPassword, setForgotPassword] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [needsConfirmation, setNeedsConfirmation] = useState(false)
  const [loading, setLoading] = useState(false)
  const router = useRouter()

  function getDestination(isAdmin: boolean) {
    const requestedPath = new URLSearchParams(window.location.search).get('next')
    if (isAdmin) return '/admin'
    return requestedPath?.startsWith('/') && !requestedPath.startsWith('//') ? requestedPath : '/'
  }

  function getConfirmationUrl() {
    const next = getDestination(false)
    return `${window.location.origin}/auth/callback?next=${encodeURIComponent(next)}`
  }

  useEffect(() => {
    let active = true
    const searchParams = new URLSearchParams(window.location.search)
    const requestedPath = searchParams.get('next')
    const forgotTimer = searchParams.get('forgot') === '1'
      ? window.setTimeout(() => setForgotPassword(true), 0)
      : undefined

    if (requestedPath === '/vendeur') {
      void (async () => {
        const { data, error: sessionError } = await supabase.auth.getSession()
        if (!active || sessionError || !data.session) return

        setLoading(true)
        try {
          await syncVendorSession(data.session.access_token, data.session.refresh_token)
          if (!active) return
          router.replace('/vendeur')
          router.refresh()
        } catch (caughtError) {
          if (active) setError(caughtError instanceof Error ? caughtError.message : 'Accès refusé.')
        } finally {
          if (active) setLoading(false)
        }
      })()
    }

    return () => {
      active = false
      if (forgotTimer !== undefined) window.clearTimeout(forgotTimer)
    }
  }, [router])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setSuccess('')
    setNeedsConfirmation(false)
    setLoading(true)

    const normalizedEmail = email.trim().toLowerCase()

    try {
      if (forgotPassword) {
        const { error } = await supabase.auth.resetPasswordForEmail(normalizedEmail, {
          redirectTo: `${window.location.origin}/reset-password`,
        })
        if (error) throw error
        setSuccess('Si cette adresse correspond à un compte, un lien de réinitialisation va lui être envoyé.')
      } else if (isSignUp) {
        if (password.length < 8) {
          setError('Choisissez un mot de passe d’au moins 8 caractères.')
          return
        }
        if (fullName.trim().length < 2) {
          setError('Saisissez votre nom complet.')
          return
        }
        if (phone.trim().replace(/\D/g, '').length < 7) {
          setError('Saisissez un numéro de téléphone valide.')
          return
        }

        const { data, error } = await supabase.auth.signUp({
          email: normalizedEmail,
          password,
          options: {
            emailRedirectTo: getConfirmationUrl(),
            data: {
              full_name: fullName.trim(),
              phone: phone.trim(),
            },
          },
        })
        if (error) throw error

        if (data.user?.identities?.length === 0) {
          setIsSignUp(false)
          setSuccess('Un compte existe déjà avec cette adresse. Connectez-vous ou utilisez « Mot de passe oublié ? ».')
        } else if (!data.session) {
          setIsSignUp(false)
          setNeedsConfirmation(true)
          setSuccess('Compte créé ! Un e-mail de confirmation vient de vous être envoyé. Cliquez sur le lien qu’il contient pour activer votre compte, puis connectez-vous.')
        } else {
          const destination = getDestination(hasJalimsAdminAccess(data.user))
          if (destination === '/vendeur') {
            await syncVendorSession(data.session.access_token, data.session.refresh_token)
          }
          router.replace(destination)
          router.refresh()
        }
      } else {
        const { data, error } = await supabase.auth.signInWithPassword({ email: normalizedEmail, password })
        if (error) {
          if (error.code === 'email_not_confirmed') setNeedsConfirmation(true)
          throw error
        }

        const destination = getDestination(hasJalimsAdminAccess(data.user))
        if (destination === '/vendeur') {
          await syncVendorSession(data.session.access_token, data.session.refresh_token)
        }
        router.replace(destination)
        router.refresh()
      }
    } catch (caughtError) {
      setError(getAuthErrorMessage(caughtError))
    } finally {
      setLoading(false)
    }
  }

  async function resendConfirmation() {
    setError('')
    setSuccess('')
    setLoading(true)
    try {
      const { error } = await supabase.auth.resend({
        type: 'signup',
        email: email.trim().toLowerCase(),
        options: { emailRedirectTo: getConfirmationUrl() },
      })
      if (error) throw error
      setSuccess('Lien de confirmation renvoyé. Vérifiez aussi le dossier indésirable.')
    } catch (caughtError) {
      setError(getAuthErrorMessage(caughtError))
    } finally {
      setLoading(false)
    }
  }

  return (
    <main className="min-h-screen flex items-center justify-center bg-gradient-to-b from-orange-50 to-white p-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <h1 className="text-3xl font-extrabold text-orange-500 tracking-tight">Jalims</h1>
            <p className="text-gray-600 text-sm mt-1 leading-relaxed">
            {forgotPassword ? 'Recevoir un lien pour choisir un nouveau mot de passe' : isSignUp ? 'Crée ton compte en quelques secondes' : 'Content de te revoir'}
          </p>
        </div>

        <form
          onSubmit={handleSubmit}
          className="bg-white p-6 rounded-2xl shadow-lg shadow-orange-100 border border-orange-100"
        >
          <div className="space-y-3">
            {isSignUp && !forgotPassword && (
              <>
                <input
                  type="text"
                  autoComplete="name"
                  placeholder="Nom complet"
                  maxLength={120}
                  value={fullName}
                  onChange={(event) => setFullName(event.target.value)}
                  className="w-full border border-gray-200 rounded-xl p-3 text-sm outline-none focus:border-orange-400 focus:ring-2 focus:ring-orange-100 transition"
                  required
                />
                <input
                  type="tel"
                  autoComplete="tel"
                  placeholder="Téléphone (ex. +221 77 000 00 00)"
                  maxLength={30}
                  value={phone}
                  onChange={(event) => setPhone(event.target.value)}
                  className="w-full border border-gray-200 rounded-xl p-3 text-sm outline-none focus:border-orange-400 focus:ring-2 focus:ring-orange-100 transition"
                  required
                />
              </>
            )}
            <input
              type="email"
              placeholder="Email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full border border-gray-200 rounded-xl p-3 text-sm outline-none focus:border-orange-400 focus:ring-2 focus:ring-orange-100 transition"
              required
            />
            {!forgotPassword && (
              <input
                type="password"
                placeholder="Mot de passe"
                minLength={isSignUp ? 8 : undefined}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full border border-gray-200 rounded-xl p-3 text-sm outline-none focus:border-orange-400 focus:ring-2 focus:ring-orange-100 transition"
                required
              />
            )}
          </div>

          {error && (
            <p className="text-red-700 text-sm mt-3 bg-red-50 rounded-lg p-3 leading-relaxed">{error}</p>
          )}

          {success && (
            <p className="text-green-800 text-sm mt-3 bg-green-50 rounded-lg p-3 leading-relaxed" role="status">{success}</p>
          )}

          {needsConfirmation && !forgotPassword && (
            <button className="login-text-button" type="button" disabled={loading} onClick={() => void resendConfirmation()}>
              Renvoyer l’e-mail de confirmation
            </button>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full bg-orange-500 hover:bg-orange-600 active:scale-[0.98] text-white font-semibold py-3 rounded-xl mt-5 transition disabled:opacity-60"
          >
            {loading ? 'Chargement...' : forgotPassword ? 'Envoyer le lien' : isSignUp ? "S'inscrire" : 'Se connecter'}
          </button>

          {isSignUp && !forgotPassword && (
            <p className="legal-login-note">
              Les <Link className="legal-login-link" href="/conditions">conditions générales</Link> de Jalims sont consultables à tout moment.
            </p>
          )}

          {!isSignUp && !forgotPassword && (
            <button className="login-text-button" type="button" onClick={() => { setError(''); setSuccess(''); setForgotPassword(true) }}>
              Mot de passe oublié ?
            </button>
          )}

          <button
            className="login-text-button"
            type="button"
            onClick={() => {
              setError('')
              setSuccess('')
              if (forgotPassword) setForgotPassword(false)
              else setIsSignUp(!isSignUp)
            }}
          >
            {forgotPassword
              ? 'Retour à la connexion'
              : isSignUp
                ? 'Déjà un compte ? Se connecter'
                : 'Pas de compte ? Créer un compte'}
          </button>
        </form>
      </div>
    </main>
  )
}