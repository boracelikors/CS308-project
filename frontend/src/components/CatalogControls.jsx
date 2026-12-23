import { SORT_OPTIONS, buildStations } from '../catalog/catalogQuery.js'

/**
 * Catalogue controls component: search input, category tuner, sorting options, and reset filters.
 * Fully accessible with explicit labels, keyboard support and ARIA attributes (SCRUM-25).
 */
export default function CatalogControls({
  categories = [],
  categoriesFailed = false,
  onCategoriesRetry,
  search = '',
  onSearchChange,
  categoryId = '',
  onCategoryChange,
  sort = '',
  onSortChange,
  onReset,
  totalCount = null,
  isLoading = false,
}) {
  const hasActiveFilters = Boolean(search.trim() || categoryId || sort)
  const stations = buildStations(categories)
  // The needle rests on "All" while the categories load, or when the URL names a removed category
  const tuned = Math.max(0, stations.findIndex((station) => station.value === categoryId))

  return (
    <div
      className="catalog-controls-container"
      aria-label="Catalogue filters and sorting"
      style={{ '--station': tuned, '--stations': stations.length }}
    >
      <form
        className="catalog-controls"
        role="search"
        onSubmit={(e) => e.preventDefault()}
      >
        {/* Category tuner: pick a station on the dial, or turn the knob */}
        <div className="tuner" role="radiogroup" aria-label="Filter products by category">
          {stations.map((station) => (
            <label key={station.value} className="tuner-station">
              <input
                type="radio"
                name="catalog-category"
                value={station.value}
                checked={station.value === categoryId}
                onChange={(e) => onCategoryChange(e.target.value)}
              />
              <span>{station.name}</span>
            </label>
          ))}
          <span className="tuner-needle" aria-hidden="true" />
        </div>

        <div className="tuner-knob" aria-hidden="true">
          <span className="tuner-knob-cap" />
          <span className="tuner-knob-pointer" />
          <input
            type="range"
            min={0}
            max={stations.length - 1}
            step={1}
            value={tuned}
            tabIndex={-1}
            onChange={(e) => onCategoryChange(stations[e.target.value].value)}
          />
        </div>

        {/* Results summary / status indicator */}
        <div className="catalog-status-bar">
          <span className="catalog-count-text" role="status" aria-live="polite">
            {isLoading
              ? 'Updating results...'
              : totalCount !== null
                ? `${totalCount} ${totalCount === 1 ? 'product' : 'products'} found`
                : ''}
          </span>
          {categoriesFailed && (
            <p className="catalog-categories-error" role="alert">
              Categories could not be loaded.{' '}
              <button type="button" className="catalog-reset-btn" onClick={onCategoriesRetry}>
                Retry
              </button>
            </p>
          )}
        </div>

        {/* Search input with label and clear button */}
        <div className="catalog-control-group catalog-control-search">
          <label htmlFor="catalog-search" className="catalog-label">
            Search
          </label>
          <div className="search-input-wrap">
            <input
              id="catalog-search"
              type="search"
              className="catalog-input"
              placeholder="Search by name or description..."
              value={search}
              maxLength={100}
              autoComplete="off"
              onChange={(e) => onSearchChange(e.target.value)}
              aria-label="Search products by name or description"
            />
            {search && (
              <button
                type="button"
                className="catalog-clear-btn"
                onClick={() => onSearchChange('')}
                aria-label="Clear search"
                title="Clear search"
              >
                ×
              </button>
            )}
          </div>
        </div>

        {/* Sorting options */}
        <div className="catalog-control-group catalog-control-sort">
          <label htmlFor="catalog-sort" className="catalog-label">
            Sort by
          </label>
          <select
            id="catalog-sort"
            className="catalog-select"
            value={sort}
            onChange={(e) => onSortChange(e.target.value)}
            aria-label="Sort catalogue products"
          >
            {SORT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        {/* Reset filters action */}
        {hasActiveFilters && (
          <div className="catalog-control-group catalog-control-reset">
            <button
              type="button"
              className="catalog-reset-btn"
              onClick={onReset}
              aria-label="Reset all search, category and sorting filters"
            >
              Reset filters
            </button>
          </div>
        )}
      </form>
    </div>
  )
}
