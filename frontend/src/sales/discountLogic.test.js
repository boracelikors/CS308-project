// node --test: pure discount screen rules (SCRUM-67)
import test from 'node:test'
import assert from 'node:assert/strict'
import { validateDiscountForm, previewPrice, emailSummary, discountErrorMessage } from './discountLogic.js'

test('the rate must be a whole percent between 1 and 90', () => {
  for (const rate of ['', '0', '91', '12.5', '-3', 'abc', ' ', '1e1']) {
    assert.ok(validateDiscountForm({ rate, productIds: [1] }).rate, `rate "${rate}"`)
  }
  assert.deepEqual(validateDiscountForm({ rate: '1', productIds: [1] }), {})
  assert.deepEqual(validateDiscountForm({ rate: ' 90 ', productIds: [1] }), {})
})

test('at least one product must be chosen', () => {
  assert.equal(validateDiscountForm({ rate: '20', productIds: [] }).productIds, 'Choose at least one product.')
})

test('the preview uses the same rounding as the server', () => {
  assert.equal(previewPrice('24990.00', '20'), '19992.00')
  assert.equal(previewPrice('18749.90', 15), '15937.42')
  assert.equal(previewPrice('1499.9', 10), '1349.91')
  assert.equal(previewPrice('24990.00', ''), null)
  assert.equal(previewPrice('24990.00', '95'), null)
  assert.equal(previewPrice('not a price', 20), null)
})

test('the email summary counts sent, waiting and failed emails', () => {
  assert.equal(emailSummary({ total: 3, sent: 3, pending: 0, sending: 0, failed: 0 }), 'Emails: 3 sent (of 3).')
  assert.equal(emailSummary({ total: 3, sent: 1, pending: 1, sending: 0, failed: 1 }), 'Emails: 1 sent, 1 waiting, 1 failed (of 3).')
  assert.match(emailSummary({ total: 0 }), /no emails were queued/)
})

test('server errors name the products involved', () => {
  const products = new Map([[7, { name: 'Soundbar' }]])
  assert.equal(
    discountErrorMessage({ code: 'ALREADY_DISCOUNTED', productIds: [7, 99] }, products),
    'Already discounted: Soundbar, #99. End that discount first.',
  )
  assert.equal(discountErrorMessage({ code: 'X', message: 'Server says no.' }), 'Server says no.')
})
