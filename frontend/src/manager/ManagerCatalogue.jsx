import { useSession } from '../auth/context.js'
import { useAccountResource } from '../orders/useAccountResource.js'
import { fetchManagerCategories } from './catalogueApi.js'
import CategoryManager from './CategoryManager.jsx'
import ManagerNav from './ManagerNav.jsx'

const loadCategories = (signal) => fetchManagerCategories({ signal })

export default function ManagerCatalogue() {
  const { user } = useSession()
  const categories = useAccountResource(`manager:${user.id}:categories`, loadCategories)

  return (
    <main className="manager-page">
      <ManagerNav />
      <h1>Catalogue</h1>
      <CategoryManager resource={categories} />
    </main>
  )
}
