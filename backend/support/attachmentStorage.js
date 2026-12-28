// SCRUM-81: where chat files are kept. A folder outside the frontend and outside any
// static route (default backend/uploads/support, git-ignored), each file under a random
// UUID with no extension, so a stored file can never be opened or run by its name.
// Files are only ever served through GET /support/attachments/:id, after the access check.
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function createFileStorage(dir) {
  const root = path.resolve(dir);
  // Only keys we generated can become a path, so "../" tricks are impossible
  const fileOf = (key) => {
    if (!KEY.test(key)) throw new Error("Invalid storage key");
    return path.join(root, key);
  };

  return {
    root,
    fileOf,
    async save(buffer) {
      await fs.mkdir(root, { recursive: true });
      const key = randomUUID();
      // "wx": never overwrite an existing file
      await fs.writeFile(fileOf(key), buffer, { flag: "wx", mode: 0o600 });
      return key;
    },
    async remove(key) {
      await fs.rm(fileOf(key), { force: true });
    },
  };
}

module.exports = { createFileStorage };
