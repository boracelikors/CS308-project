import { useSession } from '../auth/context.js'
import { useAccountResource } from '../orders/useAccountResource.js'
import { fetchManagerCategories } from './catalogueApi.js'
import CategoryManager from './CategoryManager.jsx'
import ManagerNav from './ManagerNav.jsx'
import ProductForm from './ProductForm.jsx'

const loadCategories = (signal) => fetchManagerCategories({ signal })

export default function ManagerCatalogue() {
  const { user } = useSession()
  const categories = useAccountResource(`manager:${user.id}:categories`, loadCategories)

  return (
    <main className="manager-page">
      <ManagerNav />
      <h1>Catalogue</h1>
      <p className="catalogue-jump">On this page: <a href="#categories-title">Categories</a> <a href="#products-title">Products</a></p>
      <CategoryManager resource={categories} />
      <section className="catalogue-section" aria-labelledby="products-title">
        <h2 id="products-title">Products</h2>
        {/* Reloading the categories updates their product counts and the choices in the form */}
        <ProductForm categories={categories.data} onAdded={categories.reload} onCategoryGone={categories.reload} />
      </section>
    </main>
  )
}
