import { useRef, useState } from 'react'
import { formatMoney } from '../format.js'
import { removeProduct } from './catalogueApi.js'
import RemoveControl from './RemoveControl.jsx'

// Every product on sale, with a way to take it off sale.
// resource: useAccountResource for GET /products. onRemoved: the category counts changed too.
export default function ProductList({ resource, onRemoved }) {
  const [message, setMessage] = useState('')
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState(false)
  const feedback = useRef(null)

  // RemoveControl disables its buttons while this runs, and busy disables every other row
  async function remove(product) {
    setBusy(true)
    setMessage('')
    setFailure('')
    try {
      await removeProduct(product.id)
      setMessage(`${product.name} was removed from the storefront.`)
    } catch (error) {
      if (error.code === 'PRODUCT_NOT_FOUND') setFailure(`${product.name} was already removed.`)
      else setFailure(error.uncertain ? `${error.message} Check the list below first.` : error.message)
    }
    setBusy(false)
    resource.reload()
    onRemoved()
    // The removed row takes the focus with it; the result is where the reader should be next
    feedback.current?.focus()
  }

  return (
    <div className="catalogue-products">
      <h3>Products on sale</h3>
      <div ref={feedback} className="catalogue-feedback" tabIndex={-1}>
        {message && <p className="catalogue-success" role="status">{message}</p>}
        {failure && <p className="field-error" role="alert">{failure}</p>}
      </div>
      {resource.status === 'loading' && <p role="status">Loading products…</p>}
      {resource.status === 'error' && (
        <p role="alert">Products could not be loaded. <button type="button" onClick={resource.reload}>Retry</button></p>
      )}
      {resource.status === 'ready' && (resource.data.length === 0 ? <p>No products on sale.</p> : (
        <ul className="manager-list catalogue-list">
          {resource.data.map((product) => (
            <li key={product.id}>
              <div>
                <h4>{product.name}</h4>
                <p>{product.category}, {formatMoney(product.price, product.currency)}, {product.quantityInStock} in stock</p>
                <p className="catalogue-note">Serial number {product.serialNumber}</p>
              </div>
              <RemoveControl name={product.name} disabled={busy} onRemove={() => remove(product)}
                consequence="Customers can no longer find or buy it. Past orders stay as they are. This cannot be undone here, and its serial number cannot be used again." />
            </li>
          ))}
        </ul>
      ))}
    </div>
  )
}
