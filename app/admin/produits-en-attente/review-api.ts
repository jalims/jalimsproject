'use client'

import { supabase } from '../../../lib/supabase'

export class AdminReviewApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'AdminReviewApiError'
  }
}

export async function requestAdminReviewApi<T>(url: string, init?: RequestInit): Promise<T> {
  const { data, error } = await supabase.auth.getSession()
  if (error || !data.session?.access_token) {
    throw new AdminReviewApiError('Votre session a expiré. Reconnectez-vous puis réessayez.', 401)
  }

  let response: Response
  try {
    response = await fetch(url, {
      ...init,
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${data.session.access_token}`,
        ...(init?.headers ?? {}),
      },
    })
  } catch {
    throw new Error('Le serveur est momentanément inaccessible. Vérifiez votre connexion puis réessayez.')
  }

  let body: unknown
  try {
    body = await response.json()
  } catch {
    throw new Error('La réponse du serveur est invalide.')
  }

  if (!response.ok) {
    const message = isRecord(body) && typeof body.error === 'string'
      ? body.error
      : 'La demande n’a pas abouti. Réessayez.'
    throw new AdminReviewApiError(message, response.status)
  }
  if (!isRecord(body)) throw new Error('La réponse du serveur est invalide.')
  return body as T
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
