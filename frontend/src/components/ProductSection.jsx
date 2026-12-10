// SCRUM-9: place ProductList inside this section once the cards are ready.
// SCRUM-10: supply the list with the response from GET /products.
export default function ProductSection({ children }) {
  return (
    <section className="product-section" id="products" aria-labelledby="products-title">
      <h2 id="products-title" className="sr-only">Explore our audio equipment</h2>
      <div className="product-content">
        {children ?? (
          <div className="collection-empty">
            <span className="empty-mark" aria-hidden="true">∿</span>
            <h3>A little quiet, for now.</h3>
            <p>Our collection is coming soon.</p>
          </div>
        )}
      </div>
    </section>
  )
}
