const MAX_UPLOAD_BYTES = 4 * 1024 * 1024
const MAX_LONG_EDGE = 1600
const QUALITIES = [0.82, 0.76, 0.7, 0.64]
const FORMATS = ['image/webp', 'image/jpeg'] as const

export async function compressVendorPhoto(file: File) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new Error('Choisissez une photo JPG, PNG ou WebP.')
  }

  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    throw new Error('Impossible de lire cette photo. Choisissez un autre fichier.')
  }

  try {
    const originalScale = Math.min(1, MAX_LONG_EDGE / Math.max(bitmap.width, bitmap.height))
    for (const extraScale of [1, 0.9, 0.8, 0.7]) {
      const scale = originalScale * extraScale
      const width = Math.max(1, Math.round(bitmap.width * scale))
      const height = Math.max(1, Math.round(bitmap.height * scale))
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d')
      if (!context) throw new Error('La compression de la photo est indisponible sur cet appareil.')

      context.drawImage(bitmap, 0, 0, width, height)
      for (const format of FORMATS) {
        for (const quality of QUALITIES) {
          const blob = await canvasToBlob(canvas, format, quality)
          if (!blob || blob.type !== format || blob.size >= MAX_UPLOAD_BYTES) continue

          const extension = format === 'image/webp' ? 'webp' : 'jpg'
          const originalName = file.name.replace(/\.[^.]+$/, '').trim() || 'photo'
          return new File([blob], `${originalName}.${extension}`, {
            type: format,
            lastModified: Date.now(),
          })
        }
      }
    }
  } finally {
    bitmap.close()
  }

  throw new Error('Cette photo reste trop volumineuse après compression. Choisissez une autre image.')
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number) {
  return new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, type, quality)
  })
}
