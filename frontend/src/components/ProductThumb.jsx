import { useEffect, useState } from 'react'
import { apiRequest } from '../api/request.js'

/**
 * Small, decorative product photo for lists that already name the product.
 * Order and delivery records carry no image, so without an `image` prop it looks
 * the product up. A missing photo or a removed product leaves a plain square.
 */
export default function ProductThumb({ productId, image }) {
  const [found, setFound] = useState(null)
  const [brokenSrc, setBrokenSrc] = useState(null)

  useEffect(() => {
    if (image || !productId) return undefined
    const controller = new AbortController()
    apiRequest(`/products/${productId}`, { signal: controller.signal })
      .then((data) => setFound({ productId, image: data?.product?.image ?? null }))
      .catch(() => {})
    return () => controller.abort()
  }, [productId, image])

  const name = image ?? (found?.productId === productId ? found.image : null)
  const src = name && (name.startsWith('http') || name.startsWith('/') ? name : `/images/${name}`)
  return (
    <span className="product-thumb" aria-hidden="true">
      {src && src !== brokenSrc && <img src={src} alt="" onError={() => setBrokenSrc(src)} />}
    </span>
  )
}
