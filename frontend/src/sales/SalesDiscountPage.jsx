// Sales manager discount screen (SCRUM-67): choose products, enter a percent, apply.
// The server enforces the sales_manager role and validates everything again.
//
// Repeated requests: every new discount gets a request key. If the answer is lost
// (network error or server error), "Apply" sends the same key again and the server
// answers with the campaign it already created instead of creating a second one.
// Any change to the form starts a new request with a new key.
import { useCallback, useEffect, useRef, useState } from 'react'
import { formatPrice } from '../utils/formatPrice.js'
import { validateDiscountForm, previewPrice, emailSummary, discountErrorMessage } from './discountLogic.js'
import { fetchSalesProducts, fetchCampaigns, applyDiscount, endCampaign, sendCampaignEmails } from './salesApi.js'

const newRequestKey = () => globalThis.crypto.randomUUID()

function useSalesData() {
  const [state, setState] = useState({ status: 'loading', products: [], campaigns: [] })
  const [version, setVersion] = useState(0)
  const reload = useCallback(() => setVersion((v) => v + 1), [])

  useEffect(() => {
    const controller = new AbortController()
    Promise.all([fetchSalesProducts({ signal: controller.signal }), fetchCampaigns({ signal: controller.signal })]).then(
      ([products, campaigns]) => setState({ status: 'ready', products, campaigns }),
      (error) => {
        if (error?.name === 'AbortError') return
        // A failed background reload keeps what is on screen
        setState((current) => (current.status === 'ready' ? current : { status: 'error', products: [], campaigns: [] }))
      },
    )
    return () => controller.abort()
  }, [version])

  return { ...state, reload }
}

function Price({ value, currency = 'TRY' }) {
  return <>{formatPrice(value)} {currency}</>
}

function DiscountForm({ products, onApplied }) {
  const [rate, setRate] = useState('')
  const [selected, setSelected] = useState([])
  const [errors, setErrors] = useState({})
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState(false)
  const requestKey = useRef(null)
  const productsById = new Map(products.map((p) => [p.id, p]))

  function changed() {
    requestKey.current = null // a different request from now on
    setFailure('')
  }

  function toggle(id) {
    changed()
    setSelected((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]))
  }

  async function submit(event) {
    event.preventDefault()
    if (busy) return
    const productIds = selected.filter((id) => productsById.has(id))
    const found = validateDiscountForm({ rate, productIds })
    setErrors(found)
    if (Object.keys(found).length > 0) return

    requestKey.current ??= newRequestKey()
    setBusy(true)
    setFailure('')
    try {
      const { campaign, replayed } = await applyDiscount({ requestKey: requestKey.current, rate: Number(rate), productIds })
      requestKey.current = null
      setRate('')
      setSelected([])
      onApplied(campaign, replayed)
    } catch (error) {
      setFailure(discountErrorMessage(error, productsById))
      // Unknown outcome: keep the key, so trying again cannot create a second campaign
      if (!error.uncertain) requestKey.current = null
      if (error.code === 'PRODUCT_NOT_FOUND' || error.code === 'ALREADY_DISCOUNTED') onApplied(null)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="discount-form" onSubmit={submit} noValidate>
      <h2>New discount</h2>
      <label htmlFor="discount-rate">Discount (%)</label>
      <input
        id="discount-rate"
        type="number"
        inputMode="numeric"
        min="1"
        max="90"
        step="1"
        value={rate}
        disabled={busy}
        aria-invalid={Boolean(errors.rate)}
        aria-describedby={errors.rate ? 'discount-rate-error' : undefined}
        onChange={(event) => { changed(); setRate(event.target.value) }}
      />
      {errors.rate && <p id="discount-rate-error" className="field-error" role="alert">{errors.rate}</p>}

      <fieldset className="discount-products" aria-describedby={errors.productIds ? 'discount-products-error' : undefined}>
        <legend>Products</legend>
        {products.length === 0 && <p>No products are on sale.</p>}
        <ul>
          {products.map((p) => {
            const preview = selected.includes(p.id) ? previewPrice(p.price, rate) : null
            return (
              <li key={p.id} className={p.discount ? 'discount-product discount-product--on-sale' : 'discount-product'}>
                <label>
                  <input
                    type="checkbox"
                    checked={selected.includes(p.id)}
                    disabled={busy || Boolean(p.discount)}
                    onChange={() => toggle(p.id)}
                  />
                  <span className="discount-product-name">{p.name}</span>
                  <span className="discount-product-meta">
                    {p.discount ? (
                      <>
                        <del><Price value={p.listPrice} currency={p.currency} /></del>{' '}
                        <Price value={p.price} currency={p.currency} /> · already {p.discount.ratePercent}% off (discount #{p.discount.campaignId})
                      </>
                    ) : (
                      <Price value={p.price} currency={p.currency} />
                    )}
                    {' · '}saved by {p.savedBy} {p.savedBy === 1 ? 'customer' : 'customers'}
                    {preview && <> · <strong>new price <Price value={preview} currency={p.currency} /></strong></>}
                  </span>
                </label>
              </li>
            )
          })}
        </ul>
      </fieldset>
      {errors.productIds && <p id="discount-products-error" className="field-error" role="alert">{errors.productIds}</p>}

      <button type="submit" disabled={busy}>
        {busy ? 'Applying…' : selected.length > 0 ? `Apply discount to ${selected.length} ${selected.length === 1 ? 'product' : 'products'}` : 'Apply discount'}
      </button>
      {failure && <p role="alert">{failure}</p>}
    </form>
  )
}

function CampaignItem({ campaign, onChanged }) {
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const waiting = campaign.notifications.pending + campaign.notifications.failed

  async function run(kind, action) {
    if (busy) return
    setBusy(kind)
    setError('')
    try {
      await action(campaign.id)
      onChanged()
    } catch (err) {
      setError(err.code === 'MAIL_NOT_CONFIGURED' ? 'Email is not set up on the server, so nothing was sent.' : err.message)
    } finally {
      setBusy('')
    }
  }

  return (
    <li>
      <h3>
        Discount #{campaign.id} · {campaign.ratePercent}% off · {campaign.status === 'active' ? 'Active' : 'Ended'}
      </h3>
      <ul className="manager-items">
        {campaign.products.map((p) => (
          <li key={p.productId}>
            {p.name}: <del><Price value={p.listPrice} /></del> → <Price value={p.discountedPrice} />
          </li>
        ))}
      </ul>
      <p>{emailSummary(campaign.notifications)}</p>
      {campaign.status === 'active' && (
        <div className="manager-actions">
          {waiting > 0 && (
            <button type="button" disabled={Boolean(busy)} onClick={() => run('send', sendCampaignEmails)}>
              {busy === 'send' ? 'Sending…' : 'Send waiting emails'}
            </button>
          )}
          <button type="button" disabled={Boolean(busy)} onClick={() => run('end', endCampaign)}>
            {busy === 'end' ? 'Ending…' : `End discount #${campaign.id}`}
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </li>
  )
}

export default function SalesDiscountPage() {
  const data = useSalesData()
  const [message, setMessage] = useState('')
  const { reload } = data

  // Emails go out right after the discount is saved; show their final state shortly after
  useEffect(() => {
    if (!message) return undefined
    const timer = setTimeout(reload, 1500)
    return () => clearTimeout(timer)
  }, [message, reload])

  function applied(campaign, replayed) {
    if (campaign) {
      const count = campaign.products.length
      const queued = campaign.notifications.total
      setMessage(
        `${replayed ? 'Already applied' : 'Applied'}: discount #${campaign.id}, ${campaign.ratePercent}% off ${count} ${count === 1 ? 'product' : 'products'}. ` +
          `${queued} ${queued === 1 ? 'email' : 'emails'} for customers who saved ${count === 1 ? 'it' : 'them'}.`,
      )
    }
    reload()
  }

  return (
    <main className="manager-page sales-page">
      <h1>Discounts</h1>
      <p>Lower the price of products. Customers who saved a product get one email for it.</p>
      {message && <p role="status">{message}</p>}
      {data.status === 'loading' && <p role="status">Loading products…</p>}
      {data.status === 'error' && (
        <p role="alert">Products could not be loaded. <button type="button" onClick={reload}>Retry</button></p>
      )}
      {data.status === 'ready' && (
        <>
          <DiscountForm products={data.products} onApplied={applied} />
          <section className="discount-campaigns" aria-labelledby="campaigns-title">
            <h2 id="campaigns-title">Recent discounts</h2>
            <button type="button" className="discount-refresh" onClick={reload}>Refresh</button>
            {data.campaigns.length === 0 ? (
              <p>No discounts yet.</p>
            ) : (
              <ul className="manager-list">
                {data.campaigns.map((c) => <CampaignItem key={c.id} campaign={c} onChanged={reload} />)}
              </ul>
            )}
          </section>
        </>
      )}
    </main>
  )
}
