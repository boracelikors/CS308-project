import { useRef, useState } from 'react'
import { addCategory, removeCategory } from './catalogueApi.js'
import RemoveControl from './RemoveControl.jsx'

const productsOnSale = (count) => `${count} ${count === 1 ? 'product' : 'products'} on sale`

// No answer or a server error: the change may have been saved, so point at the reloaded list
const failureText = (error) => (error.uncertain ? `${error.message} Check the list below first.` : error.message)

// resource: useAccountResource for GET /manager/categories
export default function CategoryManager({ resource }) {
  const [name, setName] = useState('')
  const [fieldError, setFieldError] = useState('')
  const [message, setMessage] = useState('')
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const feedback = useRef(null)

  // One change at a time; every change starts with clean messages
  async function run(change) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setMessage('')
    setFailure('')
    setFieldError('')
    try {
      await change()
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  function add(event) {
    event.preventDefault()
    const typed = name.trim()
    if (!typed) {
      setMessage('')
      setFieldError('Enter a category name.')
      return
    }
    run(async () => {
      try {
        const { category, restored } = await addCategory(typed)
        setName('')
        setMessage(restored
          ? `${category.name} is back in the storefront.`
          : `${category.name} was added. Customers can now choose it in the storefront.`)
        resource.reload()
      } catch (error) {
        if (error.code === 'CATEGORY_NAME_TAKEN') setFieldError(error.message)
        else if (error.fields?.name) setFieldError(error.fields.name)
        else setFailure(failureText(error))
        if (error.uncertain) resource.reload()
      }
    })
  }

  const remove = (category) => run(async () => {
    try {
      await removeCategory(category.id)
      setMessage(`${category.name} was removed from the storefront.`)
    } catch (error) {
      if (error.code === 'CATEGORY_NOT_EMPTY') {
        setFailure(`${category.name} still has ${productsOnSale(error.productCount)}, so it was not removed.`)
      } else if (error.code === 'CATEGORY_NOT_FOUND') {
        setFailure(`${category.name} was already removed.`)
      } else setFailure(failureText(error))
    }
    resource.reload()
    // The removed row takes the focus with it; the result is where the reader should be next
    feedback.current?.focus()
  })

  return (
    <section className="catalogue-section" aria-labelledby="categories-title">
      <h2 id="categories-title">Categories</h2>
      <form className="catalogue-form" onSubmit={add} noValidate>
        <label htmlFor="category-name">New category name</label>
        <input id="category-name" value={name} maxLength={100} autoComplete="off" disabled={busy}
          aria-invalid={Boolean(fieldError)} aria-describedby={fieldError ? 'category-name-error' : undefined}
          onChange={(event) => { setName(event.target.value); setFieldError('') }} />
        {fieldError && <p id="category-name-error" className="field-error" role="alert">{fieldError}</p>}
        <button disabled={busy}>Add category</button>
      </form>
      <div ref={feedback} className="catalogue-feedback" tabIndex={-1}>
        {message && <p className="catalogue-success" role="status">{message}</p>}
        {failure && <p className="field-error" role="alert">{failure}</p>}
      </div>

      {resource.status === 'loading' && <p role="status">Loading categories…</p>}
      {resource.status === 'error' && (
        <p role="alert">Categories could not be loaded. <button type="button" onClick={resource.reload}>Retry</button></p>
      )}
      {resource.status === 'ready' && (resource.data.length === 0 ? <p>No categories yet.</p> : (
        <ul className="manager-list catalogue-list">
          {resource.data.map((category) => (
            <li key={category.id}>
              <div>
                <h3>{category.name}</h3>
                <p>{category.productCount === 0 ? 'No products on sale' : productsOnSale(category.productCount)}</p>
              </div>
              {category.productCount > 0
                ? <p className="catalogue-note">Remove its products before removing this category.</p>
                : <RemoveControl name={category.name} disabled={busy} onRemove={() => remove(category)}
                    consequence="Customers can no longer choose it in the storefront. Adding the same name brings it back." />}
            </li>
          ))}
        </ul>
      ))}
    </section>
  )
}
