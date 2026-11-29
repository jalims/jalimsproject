export class VendorApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'VendorApiError'
  }
}

export async function requestVendorApi<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(url, {
      ...init,
      cache: 'no-store',
      credentials: 'same-origin',
    })
  } catch {
    throw new Error('Connexion impossible. Vérifiez votre réseau puis réessayez.')
  }

  let payload: unknown = null
  try {
    payload = await response.json()
  } catch {
    if (response.ok) throw new Error('La réponse du serveur est invalide.')
  }

  if (!response.ok) {
    const message = isRecord(payload) && typeof payload.error === 'string'
      ? payload.error
      : 'La demande n’a pas abouti. Réessayez.'
    throw new VendorApiError(message, response.status)
  }
  if (payload === null) throw new Error('La réponse du serveur est invalide.')
  return payload as T
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
