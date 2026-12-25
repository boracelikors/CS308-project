// Rules for the "Add a product" form. Pure functions, no React.
// The server checks everything again (backend/products/catalogValidation.js); the limits match it.

// Pictures in frontend/public/images. The store has no upload, so a product uses one of these.
export const PRODUCT_IMAGES = [
  'atmos-soundbar.jpg', 'bookshelf-monitors.jpg', 'broadcast-microphone.jpg', 'compact-soundbar.jpg',
  'dj-controller.jpg', 'floorstanding-towers.jpg', 'four-channel-dj.jpg', 'headphones.jpg',
  'microphone.jpg', 'planar-headphones.jpg', 'ported-subwoofer.jpg', 'sealed-subwoofer.jpg',
  'soundbar.jpg', 'speaker.jpg', 'standalone-dj.jpg', 'studio-headphones.jpg',
  'studio-monitors.jpg', 'subwoofer.jpg', 'tube-microphone.jpg', 'wireless-headphones.jpg',
]

export const EMPTY_PRODUCT = {
  name: '', categoryId: '', model: '', serialNumber: '', description: '',
  price: '', quantityInStock: '', warrantyStatus: '', distributor: '', image: '',
}

const MAX_STOCK = 2147483647
const SERIAL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/

// field: [longest length, message]
const TEXT_RULES = {
  name: [150, 'Enter a product name (up to 150 characters).'],
  model: [100, 'Enter the model (up to 100 characters).'],
  description: [2000, 'Enter a description (up to 2000 characters).'],
  warrantyStatus: [100, 'Enter the warranty, for example "2 years".'],
  distributor: [150, 'Enter the distributor (up to 150 characters).'],
}

// "1499,90" is how prices are typed in Turkey; the server expects a point.
// "1.499" stays invalid: it could mean 1499 or 1.499, so the manager has to decide.
function parsePrice(text) {
  const price = text.replace(',', '.')
  return /^\d{1,10}(\.\d{1,2})?$/.test(price) ? price : null
}

// Returns { errors, body }. body is ready for POST /manager/products, or null when there are errors.
export function validateProduct(values) {
  const text = Object.fromEntries(Object.entries(values).map(([field, value]) => [field, value.trim()]))
  const errors = {}

  for (const [field, [max, message]] of Object.entries(TEXT_RULES)) {
    if (text[field].length < 1 || text[field].length > max) errors[field] = message
  }
  if (!text.categoryId) errors.categoryId = 'Choose a category.'
  if (!SERIAL_PATTERN.test(text.serialNumber)) {
    errors.serialNumber = 'Enter a serial number using letters, digits, ".", "_", "/" or "-".'
  }
  const price = parsePrice(text.price)
  if (price === null) errors.price = 'Enter a price like 1499.90, without a thousands separator.'
  // An empty field must not become 0, so the text is checked before it is converted
  if (!/^\d+$/.test(text.quantityInStock) || Number(text.quantityInStock) > MAX_STOCK) {
    errors.quantityInStock = 'Enter the stock as a whole number, 0 or more.'
  }
  if (!text.image) errors.image = 'Choose a picture.'

  if (Object.keys(errors).length > 0) return { errors, body: null }
  return {
    errors,
    body: { ...text, categoryId: Number(text.categoryId), quantityInStock: Number(text.quantityInStock), price },
  }
}
