// SCRUM-80: the cookie that lets a guest (not signed in) come back to their support chat.
// The cookie holds a random 64-character token; the database only stores its SHA-256
// hash. HttpOnly so page scripts cannot read it; path /support so it is only sent to the
// support API and the support WebSocket.
const { hashGuestToken } = require("./supportRules");

const GUEST_COOKIE = "dobby.support";
const GUEST_COOKIE_MAX_AGE_MS = 24 * 60 * 60 * 1000; // one day

// Minimal Cookie header parser ("a=1; b=2" -> { a: "1", b: "2" }); bad parts are skipped
function parseCookies(header) {
  const cookies = {};
  if (typeof header !== "string") return cookies;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    let value = part.slice(eq + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      continue;
    }
    if (name && !(name in cookies)) cookies[name] = value;
  }
  return cookies;
}

// Hash of a valid guest token from the request, or null
function readGuestTokenHash(cookieHeader) {
  return hashGuestToken(parseCookies(cookieHeader)[GUEST_COOKIE]);
}

function setGuestCookie(res, token, { secureCookie = false } = {}) {
  res.cookie(GUEST_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: secureCookie,
    path: "/support",
    maxAge: GUEST_COOKIE_MAX_AGE_MS,
  });
}

module.exports = { GUEST_COOKIE, parseCookies, readGuestTokenHash, setGuestCookie };
