export class VendorSessionError extends Error {
  constructor(message: string, public readonly status?: number) {
    super(message)
    this.name = 'VendorSessionError'
  }
}

export async function syncVendorSession(accessToken: string, refreshToken: string) {
  let response: Response
  try {
    response = await fetch('/api/auth/vendor-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ access_token: accessToken, refresh_token: refreshToken }),
    })
  } catch {
    throw new VendorSessionError('Connexion impossible. Vérifiez votre réseau puis réessayez.')
  }

  let responseBody: unknown
  try {
    responseBody = await response.json()
  } catch {
    throw new VendorSessionError('La connexion à l’espace vendeur n’a pas pu être vérifiée.', response.status)
  }
  if (!response.ok) {
    const message = typeof responseBody === 'object'
      && responseBody !== null
      && 'error' in responseBody
      && typeof responseBody.error === 'string'
      ? responseBody.error
      : 'La connexion à l’espace vendeur n’a pas pu être vérifiée.'
    throw new VendorSessionError(message, response.status)
  }
}
