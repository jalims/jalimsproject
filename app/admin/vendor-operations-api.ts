import { logClientError } from '../../lib/user-facing-errors'
import { supabase } from '../../lib/supabase'

export async function requestVendorAdminApi<T>(url: string, init?: RequestInit): Promise<T> {
  const { data, error } = await supabase.auth.getSession()
  if (error || !data.session?.access_token) {
    if (error) logClientError('Vendor operations admin session load failed', error)
    throw new Error('Votre session administrateur a expiré. Reconnectez-vous puis réessayez.')
  }

  let response: Response
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${data.session.access_token}`,
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...init?.headers,
      },
      cache: 'no-store',
    })
  } catch {
    throw new Error('Connexion impossible. Vérifiez votre réseau puis réessayez.')
  }

  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    throw new Error('La réponse du serveur est invalide.')
  }
  if (!response.ok) {
    const message = typeof payload === 'object'
      && payload !== null
      && 'error' in payload
      && typeof payload.error === 'string'
      ? payload.error
      : 'La demande n’a pas abouti. Réessayez.'
    throw new Error(message)
  }
  return payload as T
}
