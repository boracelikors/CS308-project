import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { addProduct } from './catalogueApi.js'
import { EMPTY_PRODUCT, PRODUCT_IMAGES, validateProduct } from './productFormLogic.js'

const pictureName = (file) => file.replace(/\.\w+$/, '').replaceAll('-', ' ')

// Label, control and error of one field, tied together for screen readers
function Field({ name, label, hint, error, wide, children }) {
  const id = `product-${name}`
  const notes = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ')
  return (
    <div className={wide ? 'catalogue-field catalogue-field--wide' : 'catalogue-field'}>
      <label htmlFor={id}>{label}</label>
      {children({ id, name, 'aria-invalid': Boolean(error), 'aria-describedby': notes || undefined })}
      {hint && <p id={`${id}-hint`} className="catalogue-note">{hint}</p>}
      {error && <p id={`${id}-error`} className="field-error">{error}</p>}
    </div>
  )
}

// categories: active categories, or null while they load. onAdded runs after the server saved a product.
export default function ProductForm({ categories, onAdded, onCategoryGone }) {
  const [values, setValues] = useState(EMPTY_PRODUCT)
  const [errors, setErrors] = useState({})
  const [refused, setRefused] = useState(0) // how many submits had field errors
  const [added, setAdded] = useState(null)
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const form = useRef(null)
  const feedback = useRef(null)

  // After a refused submit, go to the first field that needs attention. Not after every change
  // of errors: they also clear while the manager types, and that must not move the focus.
  useEffect(() => {
    if (refused > 0) form.current?.querySelector('[aria-invalid="true"]')?.focus()
  }, [refused])

  function refuse(fields) {
    setErrors(fields)
    setRefused((n) => n + 1)
  }

  function change(event) {
    const { name, value } = event.target
    setValues((current) => ({ ...current, [name]: value }))
    setErrors(({ [name]: _fixed, ...rest }) => rest)
  }

  async function submit(event) {
    event.preventDefault()
    if (lock.current) return
    setAdded(null)
    setFailure('')
    const checked = validateProduct(values)
    if (!checked.body) return refuse(checked.errors)
    setErrors({})

    lock.current = true
    setBusy(true)
    try {
      const product = await addProduct(checked.body)
      setValues(EMPTY_PRODUCT)
      setAdded(product)
      feedback.current?.focus()
      onAdded(product)
    } catch (error) {
      if (error.code === 'SERIAL_NUMBER_TAKEN') {
        refuse({ serialNumber: 'Another product already uses this serial number. Removed products keep theirs.' })
      } else if (error.fields) {
        refuse(error.fields)
        if (error.fields.categoryId) onCategoryGone()
      } else {
        // A serial number works only once, so sending the same form again cannot add the product twice
        setFailure(error.uncertain
          ? `${error.message} The product may already be saved. You can send the form again: it cannot be added twice.`
          : error.message)
        feedback.current?.focus()
      }
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  const input = (props) => (control) => (
    <input {...control} {...props} value={values[control.name]} onChange={change} disabled={busy} autoComplete="off" />
  )
  const count = Object.keys(errors).length

  return (
    <>
      <form ref={form} className="catalogue-form product-form" onSubmit={submit} noValidate aria-labelledby="add-product-title">
        <h3 id="add-product-title">Add a product</h3>
        <Field name="name" label="Product name" error={errors.name} wide>{input({ maxLength: 150 })}</Field>
        <Field name="categoryId" label="Category" error={errors.categoryId}>
          {(control) => (
            <select {...control} value={values.categoryId} onChange={change} disabled={busy || !categories}>
              <option value="">{categories ? 'Choose a category' : 'Loading…'}</option>
              {categories?.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
            </select>
          )}
        </Field>
        <Field name="model" label="Model" error={errors.model}>{input({ maxLength: 100 })}</Field>
        <Field name="serialNumber" label="Serial number" hint="Each serial number can be used once." error={errors.serialNumber}>
          {input({ maxLength: 100 })}
        </Field>
        <Field name="distributor" label="Distributor" error={errors.distributor}>{input({ maxLength: 150 })}</Field>
        <Field name="price" label="Price (TRY)" hint="For example 1499.90" error={errors.price}>{input({ inputMode: 'decimal' })}</Field>
        <Field name="quantityInStock" label="Stock" error={errors.quantityInStock}>{input({ inputMode: 'numeric' })}</Field>
        <Field name="warrantyStatus" label="Warranty" hint="For example 2 years" error={errors.warrantyStatus}>{input({ maxLength: 100 })}</Field>
        <Field name="image" label="Picture" error={errors.image}>
          {(control) => (
            <>
              <select {...control} value={values.image} onChange={change} disabled={busy}>
                <option value="">Choose a picture</option>
                {PRODUCT_IMAGES.map((file) => <option key={file} value={file}>{pictureName(file)}</option>)}
              </select>
              {values.image && <img className="product-form-picture" src={`/images/${values.image}`} alt={`Preview: ${pictureName(values.image)}`} />}
            </>
          )}
        </Field>
        <Field name="description" label="Description" error={errors.description} wide>
          {(control) => <textarea {...control} rows={5} maxLength={2000} value={values.description} onChange={change} disabled={busy} />}
        </Field>
        {count > 0 && (
          <p className="field-error catalogue-field--wide" role="alert">
            {count === 1 ? '1 field needs' : `${count} fields need`} your attention.
          </p>
        )}
        <button disabled={busy}>{busy ? 'Adding…' : 'Add product'}</button>
      </form>
      <div ref={feedback} className="catalogue-feedback" tabIndex={-1}>
        {added && (
          <p className="catalogue-success" role="status">
            {added.name} was added. <Link to={`/products/${added.id}`}>See it in the storefront</Link>
          </p>
        )}
        {failure && <p className="field-error" role="alert">{failure}</p>}
      </div>
    </>
  )
}
