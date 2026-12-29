// Gives the 14 demo products their own photos without touching stock or prices,
// so databases seeded earlier get them without running the seeds again.
// Rows whose image was already changed by hand are left alone.

const IMAGES = [
  [1, "speaker.jpg", "bookshelf-monitors.jpg"],
  [2, "soundbar.jpg", "atmos-soundbar.jpg"],
  [3, "subwoofer.jpg", "sealed-subwoofer.jpg"],
  [4, "microphone.jpg", "tube-microphone.jpg"],
  [5, "headphones.jpg", "planar-headphones.jpg"],
  [6, "dj-controller.jpg", "four-channel-dj.jpg"],
  [7, "soundbar.jpg", "compact-soundbar.jpg"],
  [8, "speaker.jpg", "floorstanding-towers.jpg"],
  [9, "headphones.jpg", "studio-headphones.jpg"],
  [10, "subwoofer.jpg", "ported-subwoofer.jpg"],
  [11, "microphone.jpg", "broadcast-microphone.jpg"],
  [12, "dj-controller.jpg", "standalone-dj.jpg"],
  [13, "speaker.jpg", "studio-monitors.jpg"],
  [14, "headphones.jpg", "wireless-headphones.jpg"],
];

exports.up = async function (knex) {
  for (const [id, before, after] of IMAGES) {
    await knex("products").where({ id, image: before }).update({ image: after });
  }
};

exports.down = async function (knex) {
  for (const [id, before, after] of IMAGES) {
    await knex("products").where({ id, image: after }).update({ image: before });
  }
};
