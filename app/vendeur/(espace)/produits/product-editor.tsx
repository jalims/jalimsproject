'use client'

import Image from 'next/image'
import Link from 'next/link'
import { useContext, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { VendorPartnerContext } from '../vendor-shell'
import { compressVendorPhoto } from './compress-photo'
import { requestVendorApi, VendorApiError } from './api'
import type {
  PendingVendorPhoto,
  VendorProduct,
  VendorProductImage,
  VendorProductValues,
} from './types'

const EMPTY_VALUES: VendorProductValues = {
  name: '',
  description: '',
  category: '',
  price: '',
  moq: '1',
  local_stock: '0',
  city: '',
  delivery_delay: '',
  stock_status: 'available',
}

type PhotoTicket = {
  uploadUrl: string
  uploadTicket: string
  storagePath: string
}

type PhotoUploadResult = {
  images: VendorProductImage[]
  product: Pick<VendorProduct, 'id' | 'status' | 'active' | 'image_url'>
}

type PhotoProgress = { label: string; percent: number | null }

export default function VendorProductEditor({ initialProductId }: { initialProductId?: string }) {
  const router = useRouter()
  const { commissionRate, autoPublish } = useContext(VendorPartnerContext)
  const [values, setValues] = useState<VendorProductValues>(EMPTY_VALUES)
  const [categories, setCategories] = useState<string[]>([])
  const [product, setProduct] = useState<VendorProduct | null>(null)
  const [productId, setProductId] = useState<string | null>(initialProductId ?? null)
  const [images, setImages] = useState<VendorProductImage[]>([])
  const [pendingPhotos, setPendingPhotos] = useState<PendingVendorPhoto[]>([])
  const pendingPhotosRef = useRef<PendingVendorPhoto[]>([])
  const [loading, setLoading] = useState(Boolean(initialProductId))
  const [saving, setSaving] = useState(false)
  const [photoBusy, setPhotoBusy] = useState(false)
  const [photoProgress, setPhotoProgress] = useState<PhotoProgress | null>(null)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  useEffect(() => {
    pendingPhotosRef.current = pendingPhotos
  }, [pendingPhotos])

  useEffect(() => () => {
    for (const photo of pendingPhotosRef.current) URL.revokeObjectURL(photo.previewUrl)
  }, [])

  useEffect(() => {
    let cancelled = false

    async function loadEditor() {
      setLoading(true)
      setError('')
      try {
        const categoryResult = await requestVendorApi<{ categories: string[] }>('/api/vendeur/categories')
        if (cancelled) return
        setCategories(categoryResult.categories)

        if (!initialProductId) return
        const [productResult, imageResult] = await Promise.all([
          requestVendorApi<{ product: VendorProduct }>(`/api/vendeur/products/${initialProductId}`),
          requestVendorApi<{ images: VendorProductImage[] }>(`/api/vendeur/products/${initialProductId}/images`),
        ])
        if (cancelled) return

        const loadedProduct = productResult.product
        setProduct(loadedProduct)
        setProductId(loadedProduct.id)
        setImages(imageResult.images)
        setValues({
          name: loadedProduct.name,
          description: loadedProduct.description ?? '',
          category: loadedProduct.category ?? '',
          price: String(loadedProduct.price),
          moq: String(loadedProduct.moq),
          local_stock: String(loadedProduct.local_stock),
          city: loadedProduct.city ?? '',
          delivery_delay: loadedProduct.delivery_delay ?? '',
          stock_status: loadedProduct.stock_status,
        })
      } catch (loadError) {
        setError(loadError instanceof VendorApiError && loadError.status === 403
          ? 'Votre accès vendeur n’est plus actif. Reconnectez-vous.'
          : loadError instanceof Error ? loadError.message : 'Impossible de charger le formulaire.')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void loadEditor()
    return () => {
      cancelled = true
    }
  }, [initialProductId])

  const readOnly = product?.status === 'pending'
  const photoCount = images.length + pendingPhotos.length
  const publicationProblems = useMemo(
    () => getPublicationProblems(values, photoCount),
    [values, photoCount],
  )
  const requiresValidation = Boolean(
    product
    && product.status === 'published'
    && !autoPublish
    && (
      values.name.trim() !== product.name
      || Number(values.price) !== Number(product.price)
      || values.category !== (product.category ?? '')
      || values.city.trim() !== product.city
      || values.delivery_delay.trim() !== product.delivery_delay
    ),
  )
  const receivedAmount = Number(values.price) > 0
    ? Math.max(0, Math.round(Number(values.price) * (1 - commissionRate / 100)))
    : null

  function updateField<Field extends keyof VendorProductValues>(field: Field, value: VendorProductValues[Field]) {
    setValues((current) => ({ ...current, [field]: value }))
    setError('')
    setSuccess('')
  }

  async function saveProduct(): Promise<VendorProduct | null> {
    const formError = getSaveError(values)
    if (formError) {
      setError(formError)
      return null
    }

    const payload = {
      name: values.name.trim(),
      description: values.description,
      category: values.category || null,
      price: Number(values.price),
      moq: Number(values.moq),
      local_stock: Number(values.local_stock),
      city: values.city.trim(),
      delivery_delay: values.delivery_delay.trim(),
      stock_status: values.stock_status,
    }

    if (!productId) {
      const result = await requestVendorApi<{ product: VendorProduct }>('/api/vendeur/products', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      setProductId(result.product.id)
      setProduct(result.product)
      return result.product
    }

    const result = await requestVendorApi<{
      product: VendorProduct
      requires_validation: boolean
    }>(`/api/vendeur/products/${productId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    setProduct(result.product)
    return result.product
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (readOnly || saving || photoBusy) return
    if (requiresValidation && !window.confirm('Votre produit sera masqué jusqu’à validation. Voulez-vous continuer ?')) {
      return
    }
    if (product?.status === 'published' && !autoPublish && pendingPhotos.length > 0) {
      setError('Terminez ou retirez l’envoi de la photo avant de modifier ces informations.')
      return
    }

    setSaving(true)
    setError('')
    setSuccess('')
    try {
      const savedProduct = await saveProduct()
      if (!savedProduct) return

      const uploaded = pendingPhotos.length === 0
        || await uploadPendingPhotos(savedProduct.id, pendingPhotos)
      if (!uploaded) return

      setSuccess(savedProduct.status === 'pending'
        ? 'Modifications enregistrées. Votre produit est masqué jusqu’à validation.'
        : 'Votre brouillon a été enregistré.')
      if (!initialProductId) {
        router.replace(`/vendeur/produits/${savedProduct.id}`)
        router.refresh()
      }
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Le produit n’a pas pu être enregistré.')
    } finally {
      setSaving(false)
    }
  }

  async function handleSubmitForReview() {
    if (readOnly || saving || photoBusy || publicationProblems.length > 0) return
    setSaving(true)
    setError('')
    setSuccess('')
    try {
      const savedProduct = await saveProduct()
      if (!savedProduct) return

      const uploaded = pendingPhotos.length === 0
        || await uploadPendingPhotos(savedProduct.id, pendingPhotos)
      if (!uploaded) return

      await requestVendorApi(`/api/vendeur/products/${savedProduct.id}/submit`, { method: 'POST' })
      router.replace('/vendeur/produits')
      router.refresh()
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Le produit n’a pas pu être envoyé.')
    } finally {
      setSaving(false)
    }
  }

  async function handlePhotoSelection(event: ChangeEvent<HTMLInputElement>) {
    const selectedFiles = Array.from(event.currentTarget.files ?? [])
    event.currentTarget.value = ''
    if (selectedFiles.length === 0 || readOnly || photoBusy) return
    if (photoCount + selectedFiles.length > 8) {
      setError('Un produit peut contenir au maximum 8 photos.')
      return
    }
    if (product?.status === 'published' && !autoPublish) {
      if (selectedFiles.length > 1) {
        setError('Pour un produit publié, envoyez une photo à la fois. Chaque changement déclenche une validation.')
        return
      }
      if (!window.confirm('Votre produit sera masqué jusqu’à validation. Ajouter cette photo ?')) return
    }

    setPhotoBusy(true)
    setError('')
    setSuccess('')
    const compressedPhotos: PendingVendorPhoto[] = []
    try {
      for (let index = 0; index < selectedFiles.length; index += 1) {
        setPhotoProgress({
          label: `Compression de la photo ${index + 1}/${selectedFiles.length}…`,
          percent: Math.round((index / selectedFiles.length) * 100),
        })
        try {
          const file = await compressVendorPhoto(selectedFiles[index])
          compressedPhotos.push({
            id: crypto.randomUUID(),
            file,
            previewUrl: URL.createObjectURL(file),
          })
        } catch (compressionError) {
          setError(compressionError instanceof Error ? compressionError.message : 'Une photo n’a pas pu être compressée.')
        }
      }

      if (compressedPhotos.length === 0) return
      setPendingPhotos((current) => [...current, ...compressedPhotos])

      if (productId) {
        await uploadPendingPhotos(productId, compressedPhotos)
      }
    } finally {
      setPhotoBusy(false)
      setPhotoProgress(null)
    }
  }

  async function uploadPendingPhotos(targetProductId: string, photos: PendingVendorPhoto[]) {
    for (let index = 0; index < photos.length; index += 1) {
      const photo = photos[index]
      try {
        const ticket = await requestVendorApi<PhotoTicket>(
          `/api/vendeur/products/${targetProductId}/images/upload-ticket`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              fileName: photo.file.name,
              contentType: photo.file.type,
              size: photo.file.size,
            }),
          },
        )
        setPhotoProgress({
          label: `Envoi de la photo ${index + 1}/${photos.length}…`,
          percent: 0,
        })
        const result = await uploadFileWithProgress(
          ticket.uploadUrl,
          ticket.uploadTicket,
          ticket.storagePath,
          photo.file,
          (percent) => setPhotoProgress({
            label: `Envoi de la photo ${index + 1}/${photos.length}…`,
            percent,
          }),
        )
        setImages(result.images)
        setProduct((current) => current ? { ...current, ...result.product } : current)
        setPendingPhotos((current) => current.filter((item) => item.id !== photo.id))
        URL.revokeObjectURL(photo.previewUrl)
      } catch (uploadError) {
        setError(uploadError instanceof Error ? uploadError.message : 'La photo n’a pas pu être envoyée.')
        return false
      }
    }
    return true
  }

  function removePendingPhoto(photoId: string) {
    setPendingPhotos((current) => {
      const photo = current.find((item) => item.id === photoId)
      if (photo) URL.revokeObjectURL(photo.previewUrl)
      return current.filter((item) => item.id !== photoId)
    })
  }

  async function deleteImage(image: VendorProductImage) {
    if (!productId || readOnly || photoBusy || saving) return
    if (
      product?.status === 'published'
      && !autoPublish
      && !window.confirm('Votre produit sera masqué jusqu’à validation. Supprimer cette photo ?')
    ) return

    setPhotoBusy(true)
    setError('')
    setSuccess('')
    try {
      const result = await requestVendorApi<{
        images: VendorProductImage[]
        product: Pick<VendorProduct, 'id' | 'status' | 'active' | 'image_url'>
      }>(`/api/vendeur/products/${productId}/images/${image.id}`, { method: 'DELETE' })
      setImages(result.images)
      setProduct((current) => current ? { ...current, ...result.product } : current)
      if (result.product.status === 'pending') {
        setSuccess('Photo supprimée. Votre produit est masqué jusqu’à validation.')
      }
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'La photo n’a pas pu être supprimée.')
    } finally {
      setPhotoBusy(false)
    }
  }

  async function retryPendingPhotos() {
    if (!productId || photoBusy || saving || readOnly || pendingPhotos.length === 0) return
    setPhotoBusy(true)
    setError('')
    try {
      await uploadPendingPhotos(productId, pendingPhotos)
    } finally {
      setPhotoBusy(false)
      setPhotoProgress(null)
    }
  }

  const canEdit = !readOnly && !loading
  const photoTiles = useMemo(() => [
    ...images.map((image) => ({ id: image.id, url: image.image_url, image, pending: null as PendingVendorPhoto | null })),
    ...pendingPhotos.map((photo) => ({ id: photo.id, url: photo.previewUrl, image: null as VendorProductImage | null, pending: photo })),
  ], [images, pendingPhotos])

  return (
    <main className="vendor-main vendor-editor-page">
      <Link className="vendor-back-link" href="/vendeur/produits">← Mes produits</Link>
      <div className="vendor-page-heading vendor-editor-heading">
        <div>
          <p className="vendor-eyebrow">ESPACE VENDEUR</p>
          <h1>{product ? 'Modifier le produit' : 'Ajouter un produit'}</h1>
          {product && <ProductStatus product={product} />}
        </div>
      </div>

      {loading ? (
        <p className="vendor-loading" role="status">Chargement du produit…</p>
      ) : (
        <>
          {error && <p className="vendor-error" role="alert">{error}</p>}
          {success && <p className="vendor-success" role="status">{success}</p>}

          {product?.status === 'rejected' && product.rejection_reason && (
            <div className="vendor-rejection-banner" role="alert">
              <strong>Motif du refus</strong>
              <p>{product.rejection_reason}</p>
            </div>
          )}
          {readOnly && (
            <div className="vendor-readonly-banner" role="status">
              Votre produit est en attente de validation. Les modifications sont temporairement désactivées.
            </div>
          )}
          {requiresValidation && !autoPublish && (
            <div className="vendor-review-warning" role="status">
              Votre produit sera masqué jusqu’à validation.
            </div>
          )}

          <form className="vendor-product-form" onSubmit={(event) => void handleSave(event)}>
            <fieldset className="vendor-form-fields" disabled={!canEdit || saving || photoBusy}>
              <div className="vendor-form-section">
                <h2>Informations du produit</h2>
                <label className="vendor-field">
                  <span>Nom du produit</span>
                  <input
                    autoComplete="off"
                    maxLength={120}
                    required
                    value={values.name}
                    onChange={(event) => updateField('name', event.currentTarget.value)}
                  />
                </label>
                <label className="vendor-field">
                  <span>Description</span>
                  <textarea
                    maxLength={3000}
                    rows={5}
                    value={values.description}
                    onChange={(event) => updateField('description', event.currentTarget.value)}
                  />
                </label>
                <label className="vendor-field">
                  <span>Catégorie</span>
                  <select
                    value={values.category}
                    onChange={(event) => updateField('category', event.currentTarget.value)}
                  >
                    <option value="">Choisir une catégorie</option>
                    {categories.map((category) => <option key={category} value={category}>{category}</option>)}
                  </select>
                </label>
                {categories.length === 0 && (
                  <p className="vendor-field-hint">Aucune catégorie n’est disponible pour le moment.</p>
                )}
              </div>

              <div className="vendor-form-section">
                <h2>Prix et quantité</h2>
                <label className="vendor-field">
                  <span>Prix de vente (FCFA)</span>
                  <input
                    inputMode="numeric"
                    min="1"
                    max="100000000"
                    required
                    step="1"
                    type="number"
                    value={values.price}
                    onChange={(event) => updateField('price', event.currentTarget.value)}
                  />
                </label>
                {receivedAmount !== null && (
                  <p className="vendor-commission-note">
                    Vous recevrez environ {new Intl.NumberFormat('fr-FR').format(receivedAmount)} FCFA par vente
                    {' '}(après commission de {new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(commissionRate)} %)
                  </p>
                )}
                <div className="vendor-fields-row">
                  <label className="vendor-field">
                    <span>MOQ (quantité minimale)</span>
                    <input
                      inputMode="numeric"
                      min="1"
                      step="1"
                      type="number"
                      value={values.moq}
                      onChange={(event) => updateField('moq', event.currentTarget.value)}
                    />
                  </label>
                  <label className="vendor-field">
                    <span>Stock disponible</span>
                    <input
                      inputMode="numeric"
                      min="0"
                      step="1"
                      type="number"
                      value={values.local_stock}
                      onChange={(event) => updateField('local_stock', event.currentTarget.value)}
                    />
                  </label>
                </div>
                <label className="vendor-field">
                  <span>Disponibilité</span>
                  <select
                    value={values.stock_status}
                    onChange={(event) => updateField('stock_status', event.currentTarget.value as VendorProductValues['stock_status'])}
                  >
                    <option value="available">Disponible</option>
                    <option value="preorder">Sur commande</option>
                    <option value="out_of_stock">Rupture de stock</option>
                  </select>
                </label>
              </div>

              <div className="vendor-form-section">
                <h2>Livraison au Sénégal</h2>
                <label className="vendor-field">
                  <span>Ville</span>
                  <input
                    maxLength={100}
                    value={values.city}
                    onChange={(event) => updateField('city', event.currentTarget.value)}
                  />
                </label>
                <label className="vendor-field">
                  <span>Délai de livraison local</span>
                  <input
                    maxLength={100}
                    value={values.delivery_delay}
                    onChange={(event) => updateField('delivery_delay', event.currentTarget.value)}
                  />
                </label>
              </div>

              <div className="vendor-form-section">
                <div className="vendor-section-heading">
                  <div>
                    <h2>Photos du produit</h2>
                    <p>{photoCount} photo{photoCount === 1 ? '' : 's'} · 3 minimum, 8 maximum · La première sera la photo principale</p>
                  </div>
                  <label className="vendor-outline-button vendor-photo-picker">
                    Ajouter des photos
                    <input
                      accept="image/jpeg,image/png,image/webp"
                      disabled={photoCount >= 8}
                      multiple
                      onChange={(event) => void handlePhotoSelection(event)}
                      type="file"
                    />
                  </label>
                </div>

                {photoTiles.length > 0 && (
                  <div className="vendor-photo-grid">
                    {photoTiles.map((tile, index) => (
                      <div className="vendor-photo-tile" key={tile.id}>
                        <div className="vendor-photo-frame">
                          <Image src={tile.url} alt="" width={320} height={240} unoptimized />
                          {index === 0 && <span className="vendor-main-photo-badge">Photo principale</span>}
                          {tile.pending && <span className="vendor-photo-pending-badge">À envoyer</span>}
                        </div>
                        {!readOnly && (
                          <button
                            className="vendor-photo-delete"
                            type="button"
                            disabled={saving || photoBusy}
                            onClick={() => tile.image
                              ? void deleteImage(tile.image)
                              : tile.pending && removePendingPhoto(tile.pending.id)}
                          >
                            Supprimer
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {photoProgress && (
                  <div className="vendor-upload-progress" role="status">
                    <span>{photoProgress.label}</span>
                    {photoProgress.percent !== null && (
                      <progress max={100} value={photoProgress.percent} aria-label="Progression de l’envoi" />
                    )}
                  </div>
                )}
                {pendingPhotos.length > 0 && productId && !readOnly && !photoBusy && (
                  <button className="vendor-text-button" type="button" onClick={() => void retryPendingPhotos()}>
                    Réessayer l’envoi des photos
                  </button>
                )}
              </div>
            </fieldset>

            {publicationProblems.length > 0 && !readOnly && (
              <div className="vendor-publication-reasons" role="status">
                <strong>Pour envoyer le produit en validation :</strong>
                <ul>
                  {publicationProblems.map((problem) => <li key={problem}>{problem}</li>)}
                </ul>
              </div>
            )}

            {!readOnly && (
              <div className="vendor-form-actions">
                <button className="vendor-outline-button" type="submit" disabled={saving || photoBusy}>
                  {saving
                    ? 'Enregistrement…'
                    : productId ? 'Enregistrer les modifications' : 'Enregistrer le brouillon'}
                </button>
                {(!product || product.status === 'draft' || product.status === 'rejected') && (
                  <button
                    className="vendor-primary-button"
                    type="button"
                    onClick={() => void handleSubmitForReview()}
                    disabled={saving || photoBusy || publicationProblems.length > 0}
                  >
                    {saving ? 'Envoi…' : 'Envoyer pour validation'}
                  </button>
                )}
              </div>
            )}
          </form>
        </>
      )}
    </main>
  )
}

function ProductStatus({ product }: { product: VendorProduct }) {
  const label = product.status === 'draft'
    ? 'Brouillon'
    : product.status === 'pending'
      ? 'En attente'
      : product.status === 'rejected'
        ? 'Refusé'
        : product.active ? 'Publié' : 'En pause'
  return <p className="vendor-editor-status">Statut : <strong>{label}</strong></p>
}

function getSaveError(values: VendorProductValues) {
  const price = Number(values.price)
  const moq = Number(values.moq)
  const stock = Number(values.local_stock)
  if (!values.name.trim()) return 'Le nom du produit est obligatoire.'
  if (!Number.isSafeInteger(price) || price < 1 || price > 100_000_000) {
    return 'Indiquez un prix entier valide en FCFA.'
  }
  if (!Number.isSafeInteger(moq) || moq < 1) return 'La quantité minimale doit être au moins 1.'
  if (!Number.isSafeInteger(stock) || stock < 0) return 'Le stock doit être un nombre positif ou nul.'
  return ''
}

function getPublicationProblems(values: VendorProductValues, photoCount: number) {
  const problems: string[] = []
  if (!values.name.trim()) problems.push('Indiquez le nom du produit.')
  if (!values.description.trim()) problems.push('Ajoutez une description.')
  if (!values.category) problems.push('Choisissez une catégorie.')
  if (!Number.isSafeInteger(Number(values.price)) || Number(values.price) < 1) {
    problems.push('Indiquez un prix de vente valide.')
  }
  if (!Number.isSafeInteger(Number(values.moq)) || Number(values.moq) < 1) {
    problems.push('Indiquez une quantité minimale valide.')
  }
  if (!Number.isSafeInteger(Number(values.local_stock)) || Number(values.local_stock) < 0) {
    problems.push('Indiquez un stock valide.')
  }
  if (!values.city.trim()) problems.push('Indiquez la ville.')
  if (!values.delivery_delay.trim()) problems.push('Indiquez le délai de livraison local.')
  if (photoCount < 3) problems.push('Ajoutez au moins 3 photos.')
  return problems
}

function uploadFileWithProgress(
  url: string,
  ticket: string,
  storagePath: string,
  file: File,
  onProgress: (percent: number) => void,
): Promise<PhotoUploadResult> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('POST', url)
    request.withCredentials = true
    request.timeout = 90_000
    request.setRequestHeader('Content-Type', file.type)
    request.setRequestHeader('X-Vendor-Upload-Ticket', ticket)
    request.setRequestHeader('X-Vendor-Storage-Path', storagePath)
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100))
    }
    request.onload = () => {
      let payload: unknown
      try {
        payload = JSON.parse(request.responseText)
      } catch {
        reject(new Error('La réponse du serveur est invalide.'))
        return
      }
      if (request.status < 200 || request.status >= 300) {
        const message = isRecord(payload) && typeof payload.error === 'string'
          ? payload.error
          : 'La photo n’a pas pu être envoyée. Réessayez.'
        reject(new VendorApiError(message, request.status))
        return
      }
      if (!isPhotoUploadResult(payload)) {
        reject(new Error('La réponse du serveur est invalide.'))
        return
      }
      resolve(payload)
    }
    request.onerror = () => reject(new Error('Connexion impossible pendant l’envoi de la photo.'))
    request.ontimeout = () => reject(new Error('L’envoi de la photo a pris trop de temps. Réessayez.'))
    request.onabort = () => reject(new Error('L’envoi de la photo a été interrompu.'))
    request.send(file)
  })
}

function isPhotoUploadResult(value: unknown): value is PhotoUploadResult {
  if (!isRecord(value) || !Array.isArray(value.images) || !isRecord(value.product)) return false
  return typeof value.product.id === 'string'
    && typeof value.product.status === 'string'
    && typeof value.product.active === 'boolean'
    && (typeof value.product.image_url === 'string' || value.product.image_url === null)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
