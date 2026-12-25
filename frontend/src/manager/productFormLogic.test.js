import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import { EMPTY_PRODUCT, PRODUCT_IMAGES, validateProduct } from './productFormLogic.js'

const FILLED = {
  name: ' Belt-Drive Turntable ', categoryId: '7', model: 'TT-1', serialNumber: 'DEMO-TT-0001',
  description: 'Two speeds.\nAcrylic platter.', price: '1499.90', quantityInStock: '5',
  warrantyStatus: '2 years', distributor: 'Demo Audio', image: 'speaker.jpg',
}
const errorsFor = (change) => validateProduct({ ...FILLED, ...change }).errors

test('a filled form becomes the request body, with numbers and trimmed text', () => {
  assert.deepEqual(validateProduct(FILLED), {
    errors: {},
    body: { ...FILLED, name: 'Belt-Drive Turntable', categoryId: 7, quantityInStock: 5 },
  })
})

test('an empty form reports all ten fields and has no body', () => {
  const { errors, body } = validateProduct(EMPTY_PRODUCT)
  assert.deepEqual(Object.keys(errors).sort(), Object.keys(EMPTY_PRODUCT).sort())
  assert.equal(body, null)
})

test('a decimal comma is accepted and sent as a point', () => {
  assert.equal(validateProduct({ ...FILLED, price: '1499,90' }).body.price, '1499.90')
})

test('unclear or negative prices are refused', () => {
  for (const price of ['1.499', '1.499,90', '1,499.90', '-5', '12.345', 'abc', '12345678901']) {
    assert.ok(errorsFor({ price }).price, price)
  }
})

test('free products are allowed, like on the server', () => {
  assert.equal(validateProduct({ ...FILLED, price: '0' }).body.price, '0')
})

test('stock must be a whole number; an empty field is not zero', () => {
  for (const quantityInStock of ['', ' ', '-1', '1.5', '1e3', '2147483648']) {
    assert.ok(errorsFor({ quantityInStock }).quantityInStock, quantityInStock)
  }
  assert.equal(validateProduct({ ...FILLED, quantityInStock: '0' }).body.quantityInStock, 0)
})

test('serial numbers follow the server pattern', () => {
  for (const serialNumber of ['', '-A1', 'A 1', 'ŞK-1', 'A'.repeat(101)]) {
    assert.ok(errorsFor({ serialNumber }).serialNumber, serialNumber)
  }
  assert.equal(errorsFor({ serialNumber: 'AB/12.3_4-5' }).serialNumber, undefined)
})

test('text longer than the server limit is refused', () => {
  for (const [field, max] of [['name', 150], ['model', 100], ['description', 2000], ['warrantyStatus', 100], ['distributor', 150]]) {
    assert.equal(errorsFor({ [field]: 'a'.repeat(max) })[field], undefined, field)
    assert.ok(errorsFor({ [field]: 'a'.repeat(max + 1) })[field], field)
  }
})

test('every picture offered by the form exists', () => {
  for (const file of PRODUCT_IMAGES) {
    assert.ok(existsSync(new URL(`../../public/images/${file}`, import.meta.url)), file)
  }
})
