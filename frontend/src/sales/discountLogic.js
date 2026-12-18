// Pure helpers for the sales manager discount screen (SCRUM-67). No React, no fetch:
// unit-tested with node --test (discountLogic.test.js).
// The server validates everything again; these rules only give instant feedback.

export const MIN_RATE = 1
export const MAX_RATE = 90

// form: { rate: string from the input, productIds: number[] }
// Returns {} when valid, otherwise { rate?, productIds? } messages.
export function validateDiscountForm({ rate, productIds }) {
  const errors = {}
  const text = String(rate ?? '').trim()
  const value = Number(text)
  if (!/^\d+$/.test(text) || value < MIN_RATE || value > MAX_RATE) {
    errors.rate = `Enter a whole percent between ${MIN_RATE} and ${MAX_RATE}.`
  }
  if (!Array.isArray(productIds) || productIds.length === 0) {
    errors.productIds = 'Choose at least one product.'
  }
  return errors
}

// "24990.00" -> 2499000 kuruş; null for anything that is not a price
function toMinor(price) {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(price ?? '').trim())
  if (!match) return null
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
}

// Same rule as the server (backend/discounts/discountRules.js): nearest kuruş, half up.
// ("24990.00", 20) -> "19992.00". Returns null when the input is not usable.
export function previewPrice(price, rate) {
  const minor = toMinor(price)
  const percent = Number(rate)
  if (minor === null || !Number.isInteger(percent) || percent < MIN_RATE || percent > MAX_RATE) return null
  const discounted = Math.floor((minor * (100 - percent) + 50) / 100)
  return `${Math.floor(discounted / 100)}.${String(discounted % 100).padStart(2, '0')}`
}

// Campaign email counts -> one short sentence for the screen
export function emailSummary(notifications) {
  const { total = 0, sent = 0, pending = 0, sending = 0, failed = 0 } = notifications ?? {}
  if (total === 0) return 'No customer had saved these products, so no emails were queued.'
  const parts = [`${sent} sent`]
  if (pending + sending > 0) parts.push(`${pending + sending} waiting`)
  if (failed > 0) parts.push(`${failed} failed`)
  return `Emails: ${parts.join(', ')} (of ${total}).`
}

// Error from POST /sales/discounts -> message for the screen
export function discountErrorMessage(error, productsById = new Map()) {
  const names = (ids) => (ids ?? []).map((id) => productsById.get(id)?.name ?? `#${id}`).join(', ')
  switch (error?.code) {
    case 'ALREADY_DISCOUNTED':
      return `Already discounted: ${names(error.productIds)}. End that discount first.`
    case 'PRODUCT_NOT_FOUND':
      return `No longer on sale: ${names(error.productIds)}. The list has been refreshed.`
    case 'DISCOUNT_TOO_SMALL':
      return `This discount would not lower the price of ${names(error.productIds)}.`
    case 'FORBIDDEN':
      return 'Only sales managers can apply discounts.'
    default:
      return error?.message || 'The discount could not be applied. Please try again.'
  }
}
