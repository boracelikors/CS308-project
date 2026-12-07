// Product-manager catalogue management (R12). Contract: docs/sprint-4-catalogue-management.md
//   GET    /categories                 everyone: active categories for the catalogue filter
//   GET    /manager/categories         product manager: active categories + products on sale
//   POST   /manager/categories         product manager: { name }
//   DELETE /manager/categories/:id     product manager: only when no products are on sale in it
//   POST   /manager/products           product manager: every R9 field
//   DELETE /manager/products/:id       product manager: takes the product off sale
// PATCH /manager/products/:id/stock stays in inventoryRoutes.js and is unchanged.
const express = require("express");
const { requireRole } = require("../auth/guards");
const { validateNewProduct, validateNewCategory } = require("./catalogValidation");
const { parsePositiveInt } = require("./productQuery");
const catalogStore = require("./catalogManagementStore");

const { CatalogError } = catalogStore;

function sendCatalogError(res, err) {
  const { fields, ...extra } = err.extra;
  const error = { code: err.code, message: err.message, ...extra };
  if (fields) error.fields = fields;
  return res.status(err.status).json({ error });
}

const validationError = (res, fields) =>
  res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Some fields are invalid.", fields } });

// Known catalogue errors become their status; anything else goes to errorHandler (500)
const handle = (run) => async (req, res, next) => {
  try {
    return await run(req, res);
  } catch (err) {
    if (err instanceof CatalogError) return sendCatalogError(res, err);
    return next(err);
  }
};

function bindStore(db) {
  return {
    listActiveCategories: () => catalogStore.listActiveCategories(db),
    listCategoriesWithCounts: () => catalogStore.listCategoriesWithCounts(db),
    createCategory: (value) => catalogStore.createCategory(db, value),
    removeCategory: (id) => catalogStore.removeCategory(db, id),
    createProduct: (value) => catalogStore.createProduct(db, value),
    removeProduct: (id) => catalogStore.removeProduct(db, id),
  };
}

// GET /categories (public)
function createCategoryRouter({ db, store = bindStore(db) }) {
  const router = express.Router();
  router.get(
    "/",
    handle(async (req, res) => res.json({ categories: await store.listActiveCategories() }))
  );
  return router;
}

// Mounted at /manager; store is injectable so the HTTP tests run without a database
function createCatalogManagementRouter({ db, store = bindStore(db) }) {
  const router = express.Router();
  const managerOnly = requireRole("product_manager");

  router.get(
    "/categories",
    managerOnly,
    handle(async (req, res) => res.json({ categories: await store.listCategoriesWithCounts() }))
  );

  router.post(
    "/categories",
    managerOnly,
    handle(async (req, res) => {
      const checked = validateNewCategory(req.body);
      if (!checked.ok) return validationError(res, checked.fields);
      const { category, restored } = await store.createCategory(checked.value);
      return res.status(201).json({ category, restored });
    })
  );

  router.delete(
    "/categories/:id",
    managerOnly,
    handle(async (req, res) => {
      const id = parsePositiveInt(req.params.id);
      if (id === null) return sendCatalogError(res, new CatalogError("CATEGORY_NOT_FOUND", 404, "Category not found."));
      await store.removeCategory(id);
      return res.status(204).end();
    })
  );

  router.post(
    "/products",
    managerOnly,
    handle(async (req, res) => {
      const checked = validateNewProduct(req.body);
      if (!checked.ok) return validationError(res, checked.fields);
      return res.status(201).json({ product: await store.createProduct(checked.value) });
    })
  );

  router.delete(
    "/products/:id",
    managerOnly,
    handle(async (req, res) => {
      const id = parsePositiveInt(req.params.id);
      if (id === null) return sendCatalogError(res, new CatalogError("PRODUCT_NOT_FOUND", 404, "Product not found."));
      await store.removeProduct(id);
      return res.status(204).end();
    })
  );

  return router;
}

module.exports = { createCatalogManagementRouter, createCategoryRouter };
