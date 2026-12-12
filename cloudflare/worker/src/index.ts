import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";

interface Env {
  DB: D1Database;
  OIDC_ISSUER: string;
  OIDC_AUDIENCE: string;
  OIDC_JWKS_URL: string;
  ALLOWED_ORIGINS?: string;
  EVENTARA_ADMIN_EMAILS?: string;
  EVENTARA_SUPERADMIN_EMAILS?: string;
}

type AuthUser = {
  subject: string;
  issuer: string;
  email: string;
  name: string;
  emailVerified: boolean;
};

type Role = "superadmin" | "admin" | "organizer" | "visitor";

type EventRow = {
  id: string; legacy_event_id: string | null; owner_id: string; legacy_owner_id?: string | null;
  organizer_name: string; publisher_name: string; published_by_name?: string; published_by_email?: string; title: string; category: string; description: string;
  cultural_relevance: string; supporting_links_json: string; format: string;
  start_date: string; end_date: string; start_time: string; end_time: string;
  venue: string; address: string; district: string; map_link: string;
  latitude: number | null; longitude: number | null; ticket_type: string;
  ticket_price: string; ticket_link: string; registration_info: string;
  ticket_types_json: string;
  contact_name: string; contact_whatsapp: string; contact_info: string; contact_alternative: string;
  responsibility_letter_name: string; poster_path: string; poster_name: string;
  poster_gallery_json?: string;
  poster_content_type: string; responsibility_letter_path: string; status: string;
  admin_note: string; created_at: string; updated_at: string; published_at: string;
  cancellation_requested: number; cancellation_reason: string;
  cancellation_requested_at: string; cancellation_admin_note: string;
  cancelled_at: string; history_json: string;
  archived_at: string; archived_by: string; archive_note: string; archived_from_status: string;
  deleted_at: string; deleted_by: string; delete_note: string; deleted_from_status: string;
  submission_key: string;
};

type ProfileRow = {
  id: string; display_name: string; type: string; description: string; city: string;
  website: string; social_link: string; avatar_url?: string | null; avatar_data_url?: string | null;
  owner_id: string; legacy_owner_id?: string | null; updated_at: string;
};

const jwksByUrl = new Map<string, ReturnType<typeof createRemoteJWKSet>>();
const now = () => new Date().toISOString();
const jakartaToday = () => new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date());
type GoPackageSettings = {
  enabled: boolean;
  maxActivePromotions: number;
  maxDurationDays: number;
};

const DEFAULT_GO_PACKAGE_SETTINGS: GoPackageSettings = {
  enabled: true,
  maxActivePromotions: 10,
  maxDurationDays: 0,
};

async function getGoPackageSettings(env: Env): Promise<GoPackageSettings> {
  const row = await env.DB.prepare(
    "SELECT enabled, max_active_promotions, max_duration_days FROM go_package_settings WHERE id = 1"
  ).first<Record<string, unknown>>();
  if (!row) return { ...DEFAULT_GO_PACKAGE_SETTINGS };
  const maxActive = Number(row.max_active_promotions);
  const maxDuration = Number(row.max_duration_days);
  return {
    enabled: Number(row.enabled) !== 0,
    maxActivePromotions: Number.isInteger(maxActive) ? Math.min(10, Math.max(1, maxActive)) : 10,
    maxDurationDays: Number.isInteger(maxDuration) ? Math.min(3650, Math.max(0, maxDuration)) : 0,
  };
}

const normalizeEmail = (value: string) => value.trim().toLowerCase();
const parseJson = <T,>(value: string | null | undefined, fallback: T): T => {
  try { return value ? JSON.parse(value) as T : fallback; } catch { return fallback; }
};

function response(data: unknown, status = 200, headers?: HeadersInit) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

function failure(message: string, status: number) {
  return response({ error: message }, status);
}

function cors(request: Request, env: Env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = (env.ALLOWED_ORIGINS || "").split(",").map(v => v.trim()).filter(Boolean);
  const headers = new Headers({
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-File-Name",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  });
  if (allowed.includes(origin)) headers.set("Access-Control-Allow-Origin", origin);
  return headers;
}

function drivePosterUrl(value: string, size = "w1600") {
  const raw = textValue(value, 1000);
  if (!raw) return "";
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.hostname !== "drive.google.com") return "";
    const pathMatch = url.pathname.match(/^\/file\/d\/([A-Za-z0-9_-]+)/);
    const fileId = pathMatch?.[1] || url.searchParams.get("id") || "";
    if (!/^[A-Za-z0-9_-]{10,}$/.test(fileId)) return "";
    return `https://drive.google.com/thumbnail?id=${encodeURIComponent(fileId)}&sz=${size}`;
  } catch {
    return "";
  }
}

type StoredPoster = {
  url: string;
  name: string;
  contentType: string;
};

function normalizePosterGallery(input: unknown): { items: StoredPoster[]; error: string } {
  if (!Array.isArray(input)) return { items: [], error: "Format galeri poster tidak valid." };
  if (input.length < 1 || input.length > 10) return { items: [], error: "Satu acara harus memiliki 1 sampai 10 poster." };
  const items: StoredPoster[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    if (!raw || typeof raw !== "object") return { items: [], error: "Data poster tidak valid." };
    const item = raw as Record<string, unknown>;
    const url = drivePosterUrl(textValue(item.url, 1000));
    if (!url) return { items: [], error: "Setiap poster harus menggunakan tautan berbagi Google Drive yang valid." };
    if (seen.has(url)) continue;
    seen.add(url);
    items.push({
      url,
      name: textValue(item.name, 180) || "Poster acara",
      contentType: "image/*",
    });
  }
  if (!items.length) return { items: [], error: "Tambahkan minimal satu poster acara." };
  return { items, error: "" };
}

async function signedMediaUrl(row: EventRow, _origin: string, _env: Env) {
  return drivePosterUrl(row.poster_path);
}

async function toEvent(row: EventRow, origin: string, env: Env) {
  const storedTicketTypes = parseJson<Array<{ name: string; price: string; quota: number | null; saleStartDate: string; saleEndDate: string; description: string }>>(
    row.ticket_types_json,
    [],
  );
  const ticketTypes = storedTicketTypes.length
    ? storedTicketTypes
    : row.ticket_type === "Berbayar" && row.ticket_price
      ? [{ name: "Tiket Umum", price: row.ticket_price, quota: null, saleStartDate: "", saleEndDate: "", description: "" }]
      : [];
  const storedPosters = parseJson<StoredPoster[]>(row.poster_gallery_json, []);
  const posterGallery = storedPosters.map(poster => ({
    url: poster.url || "",
    name: poster.name || "Poster acara",
    contentType: poster.contentType || "image/*",
  })).filter(poster => !!poster.url);
  const legacyPosterUrl = await signedMediaUrl(row, origin, env);
  return {
    id: row.id,
    eventId: row.legacy_event_id || row.id,
    ownerId: row.owner_id,
    organizerName: row.organizer_name || "",
    publisherName: row.publisher_name || "",
    publishedByName: row.published_by_name || "",
    publishedByEmail: row.published_by_email || "",
    title: row.title,
    category: row.category,
    description: row.description,
    culturalRelevance: row.cultural_relevance,
    supportingLinks: parseJson<string[]>(row.supporting_links_json, []),
    format: row.format,
    startDate: row.start_date,
    endDate: row.end_date,
    startTime: row.start_time,
    endTime: row.end_time,
    venue: row.venue,
    address: row.address,
    district: row.district,
    mapLink: row.map_link,
    latitude: row.latitude,
    longitude: row.longitude,
    ticketType: row.ticket_type,
    ticketPrice: row.ticket_price,
    ticketTypes,
    ticketLink: row.ticket_link,
    registrationInfo: row.registration_info,
    contactName: row.contact_name || "",
    contactWhatsapp: row.contact_whatsapp || "",
    contactInfo: row.contact_info || "",
    contactAlternative: row.contact_alternative || "",
    responsibilityLetterName: row.responsibility_letter_name,
    posterPath: row.poster_path,
    posterName: row.poster_name,
    posterContentType: row.poster_content_type,
    posterGallery,
    responsibilityLetterPath: row.responsibility_letter_path,
    status: row.cancellation_requested ? "cancellation_requested" : row.status,
    adminNote: row.admin_note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    publishedAt: row.published_at,
    cancellationRequested: Boolean(row.cancellation_requested),
    cancellationReason: row.cancellation_reason,
    cancellationRequestedAt: row.cancellation_requested_at,
    cancellationAdminNote: row.cancellation_admin_note,
    cancelledAt: row.cancelled_at,
    archivedAt: row.archived_at || "",
    archivedBy: row.archived_by || "",
    archiveNote: row.archive_note || "",
    archivedFromStatus: row.archived_from_status || "",
    deletedAt: row.deleted_at || "",
    deletedBy: row.deleted_by || "",
    deleteNote: row.delete_note || "",
    deletedFromStatus: row.deleted_from_status || "",
    expired: row.status === "published" && !!row.end_date && row.end_date < jakartaToday(),
    history: parseJson<Array<{ at: string; action: string; note?: string }>>(row.history_json, []),
    posterUrl: posterGallery[0]?.url || legacyPosterUrl,
  };
}

function toProfile(row: ProfileRow) {
  return {
    id: row.id,
    displayName: row.display_name,
    type: row.type,
    description: row.description,
    city: row.city,
    website: row.website,
    socialLink: row.social_link,
    avatarUrl: row.avatar_url || "",
    avatarDataUrl: row.avatar_data_url || "",
    ownerId: row.owner_id,
    updatedAt: row.updated_at,
  };
}

async function authenticate(request: Request, env: Env): Promise<AuthUser | null> {
  const header = request.headers.get("Authorization") || "";
  const token = header.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token || !env.OIDC_ISSUER || !env.OIDC_AUDIENCE || !env.OIDC_JWKS_URL) return null;

  try {
    let jwks = jwksByUrl.get(env.OIDC_JWKS_URL);
    if (!jwks) {
      jwks = createRemoteJWKSet(new URL(env.OIDC_JWKS_URL));
      jwksByUrl.set(env.OIDC_JWKS_URL, jwks);
    }
    const trustedIssuers = env.OIDC_ISSUER === "https://accounts.google.com"
      ? ["https://accounts.google.com", "accounts.google.com"]
      : env.OIDC_ISSUER;
    const verified = await jwtVerify(token, jwks, {
      issuer: trustedIssuers,
      audience: env.OIDC_AUDIENCE,
    });
    const claims: JWTPayload = verified.payload;
    if (!claims.sub || typeof claims.email !== "string" || claims.email_verified !== true) return null;
    return {
      subject: claims.sub,
      issuer: String(claims.iss || env.OIDC_ISSUER),
      email: normalizeEmail(claims.email),
      name: typeof claims.name === "string" ? claims.name : "",
      emailVerified: claims.email_verified === true,
    };
  } catch {
    return null;
  }
}

async function legacyOwnerIds(user: AuthUser, env: Env): Promise<string[]> {
  const result = await env.DB.prepare(
    "SELECT legacy_user_id FROM user_identity_map WHERE oidc_issuer = ? AND oidc_subject = ? AND mapping_status = 'verified'"
  ).bind(user.issuer, user.subject).all<{ legacy_user_id: string }>();
  return [user.subject, ...(result.results || []).map(row => row.legacy_user_id)];
}

function emailList(value?: string) {
  return (value || "").split(/[;,\r\n]+/).map(normalizeEmail).filter(Boolean);
}

async function roleFor(user: AuthUser, env: Env): Promise<Role> {
  if (!user.emailVerified) return "organizer";
  if (emailList(env.EVENTARA_SUPERADMIN_EMAILS).includes(user.email)) return "superadmin";
  const admin = await env.DB.prepare(
    "SELECT active FROM admins WHERE email = ? LIMIT 1"
  ).bind(user.email).first<{ active: number }>();
  if (admin?.active) return "admin";
  if (emailList(env.EVENTARA_ADMIN_EMAILS).includes(user.email)) return "admin";
  return "organizer";
}

async function recordUserLogin(user: AuthUser, env: Env) {
  const role = await roleFor(user, env);
  const timestamp = now();
  await env.DB.prepare(
    `INSERT INTO user_directory (user_id, oidc_issuer, email, name, role, first_seen_at, last_login_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       oidc_issuer = excluded.oidc_issuer,
       email = excluded.email,
       name = excluded.name,
       role = excluded.role,
       last_login_at = excluded.last_login_at,
       last_seen_at = excluded.last_seen_at`
  ).bind(user.subject, user.issuer, user.email, user.name || "", role, timestamp, timestamp, timestamp).run();
  return role;
}

async function requireRole(user: AuthUser, env: Env, minimum: "admin" | "superadmin" = "admin") {
  const role = await roleFor(user, env);
  if (minimum === "superadmin" && role !== "superadmin") return failure("Akses khusus superadmin.", 403);
  if (role !== "admin" && role !== "superadmin") return failure("Akses khusus admin.", 403);
  return null;
}

async function allEvents(env: Env) {
  const collected: EventRow[] = [];
  const pageSize = 500;
  let offset = 0;
  while (true) {
    const result = await env.DB.prepare(
      "SELECT * FROM events ORDER BY created_at DESC, id ASC LIMIT ? OFFSET ?"
    ).bind(pageSize, offset).all<EventRow>();
    const page = result.results || [];
    collected.push(...page);
    if (page.length < pageSize) break;
    offset += pageSize;
  }
  return collected;
}

async function allProfiles(env: Env) {
  const collected: ProfileRow[] = [];
  const pageSize = 500;
  let offset = 0;
  while (true) {
    const result = await env.DB.prepare(
      "SELECT * FROM organizer_profiles ORDER BY updated_at DESC, id ASC LIMIT ? OFFSET ?"
    ).bind(pageSize, offset).all<ProfileRow>();
    const page = result.results || [];
    collected.push(...page);
    if (page.length < pageSize) break;
    offset += pageSize;
  }
  return collected;
}

async function allDirectoryUsers(env: Env) {
  const collected: Array<Record<string, unknown>> = [];
  const pageSize = 500;
  let offset = 0;
  while (true) {
    const result = await env.DB.prepare(
      "SELECT user_id, email, name, role, first_seen_at, last_login_at, last_seen_at FROM user_directory ORDER BY last_login_at DESC, email ASC LIMIT ? OFFSET ?"
    ).bind(pageSize, offset).all<Record<string, unknown>>();
    const page = result.results || [];
    collected.push(...page);
    if (page.length < pageSize) break;
    offset += pageSize;
  }
  return collected;
}

async function allAdminRows(env: Env) {
  const collected: Array<Record<string, unknown>> = [];
  const pageSize = 500;
  let offset = 0;
  while (true) {
    const result = await env.DB.prepare(
      "SELECT email, active, created_at, updated_at, granted_by, revoked_by FROM admins ORDER BY active DESC, email ASC LIMIT ? OFFSET ?"
    ).bind(pageSize, offset).all<Record<string, unknown>>();
    const page = result.results || [];
    collected.push(...page);
    if (page.length < pageSize) break;
    offset += pageSize;
  }
  return collected;
}

async function allAuditRows(env: Env) {
  const collected: Array<Record<string, unknown>> = [];
  const pageSize = 500;
  let offset = 0;
  while (true) {
    const result = await env.DB.prepare(
      "SELECT * FROM admin_audit ORDER BY created_at DESC, id ASC LIMIT ? OFFSET ?"
    ).bind(pageSize, offset).all<Record<string, unknown>>();
    const page = result.results || [];
    collected.push(...page);
    if (page.length < pageSize) break;
    offset += pageSize;
  }
  return collected;
}

async function allProfilesFor(user: AuthUser, env: Env) {
  const ids = await legacyOwnerIds(user, env);
  const marks = ids.map(() => "?").join(",");
  const result = await env.DB.prepare(
    `SELECT * FROM organizer_profiles WHERE owner_id IN (${marks}) OR legacy_owner_id IN (${marks}) LIMIT 1`
  ).bind(...ids, ...ids).first<ProfileRow>();
  return result || null;
}

async function eventsForOwner(user: AuthUser, env: Env) {
  const ids = await legacyOwnerIds(user, env);
  const marks = ids.map(() => "?").join(",");
  const collected: EventRow[] = [];
  const pageSize = 500;
  let offset = 0;
  while (true) {
    const result = await env.DB.prepare(
      `SELECT * FROM events WHERE owner_id IN (${marks}) OR legacy_owner_id IN (${marks}) ORDER BY created_at DESC, id ASC LIMIT ? OFFSET ?`
    ).bind(...ids, ...ids, pageSize, offset).all<EventRow>();
    const page = result.results || [];
    collected.push(...page);
    if (page.length < pageSize) break;
    offset += pageSize;
  }
  return collected;
}

async function audit(env: Env, user: AuthUser, action: string, target = "", details = "") {
  const id = "aud_" + crypto.randomUUID().replace(/-/g, "");
  await env.DB.prepare(
    "INSERT INTO admin_audit (id, actor_user_id, actor_email, action, target, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, user.subject, user.email, action, target.slice(0, 180), details.slice(0, 500), now()).run();
}

type EventInput = {
  title?: string; organizerName?: string; category?: string; description?: string; culturalRelevance?: string;
  supportingLinks?: string[]; format?: string; startDate?: string; endDate?: string;
  startTime?: string; endTime?: string; venue?: string; address?: string; district?: string;
  mapLink?: string; latitude?: string | number; longitude?: string | number;
  ticketType?: string; ticketPrice?: string; ticketTypes?: Array<{
    name?: string; price?: string | number; quota?: string | number | null;
    saleStartDate?: string; saleEndDate?: string; description?: string;
  }>;
  ticketLink?: string; registrationInfo?: string;
  contactName?: string; contactWhatsapp?: string; contactInfo?: string; contactAlternative?: string;
  status?: string; posterUrl?: string; posterName?: string;
  posterGallery?: Array<{ key?: string; url?: string; name?: string; contentType?: string }>;
  responsibilityLetterName?: string;
  submissionKey?: string;
};

async function readBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const value = await request.json();
    return value && typeof value === "object" ? value as Record<string, unknown> : {};
  } catch { return {}; }
}

function textValue(value: unknown, max = 4000) {
  return String(value ?? "").trim().slice(0, max);
}

type GeoPoint = { latitude: number; longitude: number };
type CachedGeoPoint = { point: GeoPoint | null; expiresAt: number };
const googleMapsCoordinateCache = new Map<string, CachedGeoPoint>();

function isValidGeoPoint(latitude: unknown, longitude: unknown): boolean {
  if (latitude === null || latitude === undefined || latitude === "" ||
      longitude === null || longitude === undefined || longitude === "") return false;
  const lat = Number(latitude);
  const lng = Number(longitude);
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

function isGoogleMapsUrl(url: URL): boolean {
  if (url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  if (host === "maps.app.goo.gl") return true;
  if (host === "goo.gl") return url.pathname === "/maps" || url.pathname.startsWith("/maps/");
  if (host === "maps.google.com" || host === "maps.google.co.id") return true;
  const googleHost = host === "google.com" || host.endsWith(".google.com") ||
    host === "google.co.id" || host.endsWith(".google.co.id");
  return googleHost && (url.pathname === "/maps" || url.pathname.startsWith("/maps/"));
}

function validGeoPoint(latitudeValue: string, longitudeValue: string): GeoPoint | null {
  const latitude = Number(latitudeValue);
  const longitude = Number(longitudeValue);
  if (!isValidGeoPoint(latitude, longitude)) return null;
  return { latitude, longitude };
}

function parseGoogleMapsCoordinates(value: string): GeoPoint | null {
  const decoded = value
    .replace(/\\u003d/gi, "=")
    .replace(/\\u0026/gi, "&")
    .replace(/%252C/gi, "%2C")
    .replace(/%2C/gi, ",");
  const patterns: Array<{ regex: RegExp; order: "latlng" | "lnglat" }> = [
    { regex: /@(-?\d{1,2}(?:\.\d+)?),\s*(-?\d{1,3}(?:\.\d+)?)/i, order: "latlng" },
    { regex: /!3d(-?\d{1,2}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)/i, order: "latlng" },
    { regex: /!4d(-?\d{1,3}(?:\.\d+)?)!3d(-?\d{1,2}(?:\.\d+)?)/i, order: "lnglat" },
    { regex: /!2d(-?\d{1,3}(?:\.\d+)?)!3d(-?\d{1,2}(?:\.\d+)?)/i, order: "lnglat" },
  ];
  for (const pattern of patterns) {
    const match = decoded.match(pattern.regex);
    if (!match) continue;
    const point = pattern.order === "latlng"
      ? validGeoPoint(match[1], match[2])
      : validGeoPoint(match[2], match[1]);
    if (point) return point;
  }
  try {
    const url = new URL(value);
    for (const key of ["q", "query", "ll", "center", "destination", "daddr"]) {
      const query = url.searchParams.get(key);
      if (!query) continue;
      const match = query.match(/^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/);
      if (match) {
        const point = validGeoPoint(match[1], match[2]);
        if (point) return point;
      }
    }
  } catch {
    // HTML snippets and URL fragments are also scanned using the patterns above.
  }
  return null;
}

async function readTextPrefix(response: Response, maxBytes = 900_000): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let output = "";
  try {
    while (total < maxBytes) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const remaining = maxBytes - total;
      const bytes = chunk.value.subarray(0, remaining);
      total += bytes.byteLength;
      output += decoder.decode(bytes, { stream: true });
      if (bytes.byteLength < chunk.value.byteLength) {
        await reader.cancel();
        break;
      }
    }
    output += decoder.decode();
  } finally {
    try { reader.releaseLock(); } catch { /* The stream may already be closed. */ }
  }
  return output;
}

async function resolveGoogleMapsCoordinates(mapLink: string): Promise<GeoPoint | null> {
  const raw = textValue(mapLink, 1000);
  if (!raw) return null;
  const cached = googleMapsCoordinateCache.get(raw);
  if (cached && cached.expiresAt > Date.now()) return cached.point;
  let point: GeoPoint | null = null;
  try {
    const initial = new URL(raw);
    if (!isGoogleMapsUrl(initial)) return null;
    point = parseGoogleMapsCoordinates(initial.href);
    if (!point) {
      let current = initial;
      for (let hop = 0; hop < 6; hop++) {
        const res = await fetch(current.href, {
          method: "GET",
          redirect: "manual",
          headers: {
            "Accept": "text/html,application/xhtml+xml",
            "User-Agent": "Mozilla/5.0 (compatible; EventaraBudaya/1.0)",
          },
          signal: AbortSignal.timeout(6500),
        });
        if ([301, 302, 303, 307, 308].includes(res.status)) {
          const location = res.headers.get("Location");
          if (!location) break;
          const next = new URL(location, current);
          if (!isGoogleMapsUrl(next)) break;
          current = next;
          point = parseGoogleMapsCoordinates(current.href);
          if (point) break;
          continue;
        }
        if (res.ok) {
          point = parseGoogleMapsCoordinates(res.url || current.href);
          if (!point) {
            const contentType = res.headers.get("Content-Type") || "";
            if (contentType.includes("text/html")) {
              const html = await readTextPrefix(res);
              point = parseGoogleMapsCoordinates(html);
            }
          }
        }
        break;
      }
    }
  } catch {
    point = null;
  }
  if (googleMapsCoordinateCache.size > 400) {
    const firstKey = googleMapsCoordinateCache.keys().next().value;
    if (firstKey) googleMapsCoordinateCache.delete(firstKey);
  }
  googleMapsCoordinateCache.set(raw, {
    point,
    expiresAt: Date.now() + (point ? 7 * 24 * 60 * 60 * 1000 : 10 * 60 * 1000),
  });
  return point;
}

async function resolveEventLocationFields<T extends { latitude: number | null; longitude: number | null }>(
  fields: T,
  mapLink: string,
  env: Env,
  existing?: EventRow,
): Promise<T> {
  const latitude = fields.latitude;
  const longitude = fields.longitude;
  if (isValidGeoPoint(latitude, longitude)) return fields;
  if (existing && existing.map_link === mapLink &&
      isValidGeoPoint(existing.latitude, existing.longitude)) {
    return { ...fields, latitude: existing.latitude, longitude: existing.longitude };
  }
  const point = await resolveGoogleMapsCoordinates(mapLink);
  return point ? { ...fields, latitude: point.latitude, longitude: point.longitude } : fields;
}

async function resolveRowsWithMapCoordinates(rows: EventRow[], env: Env): Promise<EventRow[]> {
  const results = rows.slice();
  let cursor = 0;
  let redirectLookups = 0;
  const workers = Array.from({ length: Math.min(8, rows.length) }, async () => {
    while (cursor < rows.length) {
      const index = cursor++;
      const row = rows[index];
      if (isValidGeoPoint(row.latitude, row.longitude) || !row.map_link) continue;
      let directPoint: GeoPoint | null = null;
      try {
        const mapUrl = new URL(row.map_link);
        if (isGoogleMapsUrl(mapUrl)) directPoint = parseGoogleMapsCoordinates(mapUrl.href);
      } catch {
        directPoint = null;
      }
      const cachedPoint = googleMapsCoordinateCache.get(row.map_link);
      const needsNetwork = !directPoint && !(cachedPoint && cachedPoint.expiresAt > Date.now());
      if (needsNetwork && redirectLookups >= 8) continue;
      if (needsNetwork) redirectLookups++;
      const point = directPoint || await resolveGoogleMapsCoordinates(row.map_link);
      if (!point) continue;
      results[index] = { ...row, latitude: point.latitude, longitude: point.longitude };
      try {
        await env.DB.prepare(
          "UPDATE events SET latitude = ?, longitude = ? WHERE id = ? AND latitude IS NULL AND longitude IS NULL"
        ).bind(point.latitude, point.longitude, row.id).run();
      } catch {
        // The resolved point is still returned for this public response.
      }
    }
  });
  await Promise.all(workers);
  return results;
}

function cleanEvent(input: EventInput) {
  const links = Array.isArray(input.supportingLinks)
    ? input.supportingLinks.filter((value): value is string => typeof value === "string" && /^https?:\/\//i.test(value.trim())).map(value => value.trim()).slice(0, 12)
    : [];
  const latitude = Number(input.latitude);
  const longitude = Number(input.longitude);
  const rawTicketTypes = Array.isArray(input.ticketTypes) ? input.ticketTypes : [];
  const ticketTypes = input.ticketType === "Berbayar"
    ? (rawTicketTypes.length ? rawTicketTypes : (textValue(input.ticketPrice, 100)
      ? [{ name: "Tiket Umum", price: textValue(input.ticketPrice, 100) }]
      : []))
    : [];
  const cleanTicketTypes = ticketTypes.map((rawTicket) => {
    const ticket = rawTicket && typeof rawTicket === "object" ? rawTicket : {};
    const quotaText = ticket.quota === null || ticket.quota === undefined || ticket.quota === "" ? "" : String(ticket.quota).trim();
    const quotaNumber = quotaText ? Number(quotaText) : null;
    return {
      name: textValue(ticket.name, 100),
      price: textValue(ticket.price, 50).replace(/[^0-9–-]/g, ""),
      quota: quotaNumber !== null && Number.isInteger(quotaNumber) && quotaNumber >= 1 && quotaNumber <= 100000000 ? quotaNumber : null,
      saleStartDate: textValue(ticket.saleStartDate, 10),
      saleEndDate: textValue(ticket.saleEndDate, 10),
      description: textValue(ticket.description, 500),
    };
  });
  return {
    title: textValue(input.title, 200),
    category: textValue(input.category, 100),
    description: textValue(input.description, 10000),
    cultural_relevance: textValue(input.culturalRelevance, 3000),
    supporting_links_json: JSON.stringify(links),
    format: ["Luring", "Daring", "Hibrida"].includes(String(input.format)) ? String(input.format) : "Luring",
    start_date: textValue(input.startDate, 20),
    end_date: textValue(input.endDate, 20),
    start_time: textValue(input.startTime, 20),
    end_time: textValue(input.endTime, 20),
    venue: textValue(input.venue, 250),
    address: textValue(input.address, 500),
    district: textValue(input.district, 120),
    map_link: /^https?:\/\//i.test(String(input.mapLink || "")) ? textValue(input.mapLink, 1000) : "",
    latitude: Number.isFinite(latitude) && input.latitude !== "" && latitude >= -90 && latitude <= 90 ? latitude : null,
    longitude: Number.isFinite(longitude) && input.longitude !== "" && longitude >= -180 && longitude <= 180 ? longitude : null,
    ticket_type: input.ticketType === "Berbayar" ? "Berbayar" : "Gratis",
    ticket_price: cleanTicketTypes[0]?.price || "",
    ticket_types_json: JSON.stringify(cleanTicketTypes),
    ticket_link: /^https?:\/\//i.test(String(input.ticketLink || "")) ? textValue(input.ticketLink, 1000) : "",
    registration_info: textValue(input.registrationInfo, 2000),
    contact_name: textValue(input.contactName, 100),
    contact_whatsapp: textValue(input.contactWhatsapp, 24),
    contact_info: textValue(input.contactInfo, 500),
    contact_alternative: textValue(input.contactAlternative, 200),
    responsibility_letter_name: textValue(input.responsibilityLetterName, 200),
  };
}



function isValidIsoDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function submissionValidationError(fields: ReturnType<typeof cleanEvent>, posterPath: string) {
  if (!fields.category) return "Kategori acara wajib dipilih.";
  if (!fields.description) return "Deskripsi acara wajib diisi.";
  if (!posterPath) return "Minimal satu poster acara wajib dilampirkan.";
  if (!isValidIsoDate(fields.start_date) || !isValidIsoDate(fields.end_date)) {
    return "Tanggal mulai dan selesai harus menggunakan tanggal yang valid.";
  }
  if (fields.end_date < fields.start_date) return "Tanggal selesai tidak boleh sebelum tanggal mulai.";
  const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if (fields.start_time && !timePattern.test(fields.start_time)) return "Format waktu mulai tidak valid.";
  if (fields.end_time && !timePattern.test(fields.end_time)) return "Format waktu selesai tidak valid.";
  if (fields.start_date === fields.end_date && fields.start_time && fields.end_time && fields.end_time < fields.start_time) {
    return "Waktu selesai tidak boleh sebelum waktu mulai.";
  }
  if (!fields.venue) return "Lokasi atau nama tempat acara wajib diisi.";
  if (fields.ticket_type === "Berbayar") {
    const ticketTypes = parseJson<Array<{ name: string; price: string; saleStartDate: string; saleEndDate: string }>>(fields.ticket_types_json, []);
    if (!ticketTypes.length) return "Tambahkan minimal satu jenis tiket untuk acara berbayar.";
    for (let index = 0; index < ticketTypes.length; index += 1) {
      const ticket = ticketTypes[index];
      const priceParts = ticket.price.split(/[–-]/).map(part => Number(part));
      if (!ticket.name || !ticket.price || !/^\d+(?:[–-]\d+)?$/.test(ticket.price) ||
          priceParts.some(value => !Number.isSafeInteger(value) || value < 1) ||
          (priceParts.length === 2 && priceParts[1] < priceParts[0])) {
        return "Nama dan harga tiket harus diisi dengan nominal yang valid untuk setiap jenis tiket.";
      }
      const hasStart = Boolean(ticket.saleStartDate);
      const hasEnd = Boolean(ticket.saleEndDate);
      if (hasStart !== hasEnd) return "Tanggal mulai dan akhir penjualan harus diisi berpasangan untuk setiap jenis tiket.";
      if (hasStart && (!isValidIsoDate(ticket.saleStartDate) || !isValidIsoDate(ticket.saleEndDate) || ticket.saleEndDate < ticket.saleStartDate)) {
        return "Periksa kembali tanggal penjualan pada setiap jenis tiket.";
      }
    }
  }
  return "";
}

function eventValues(record: Record<string, unknown>) {
  const columns = Object.keys(record);
  return { columns, values: columns.map(column => record[column]) };
}

async function insertEvent(env: Env, record: Record<string, unknown>) {
  const { columns, values } = eventValues(record);
  const sql = `INSERT INTO events (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`;
  await env.DB.prepare(sql).bind(...values).run();
}

async function updateEvent(env: Env, id: string, record: Record<string, unknown>) {
  const { columns, values } = eventValues(record);
  const sql = `UPDATE events SET ${columns.map(column => column + " = ?").join(",")} WHERE id = ?`;
  const result = await env.DB.prepare(sql).bind(...values, id).run();
  return (result.meta.changes || 0) > 0;
}

async function updateEventIfStatus(env: Env, id: string, expectedStatus: string, record: Record<string, unknown>) {
  const { columns, values } = eventValues(record);
  const sql = `UPDATE events SET ${columns.map(column => column + " = ?").join(",")} WHERE id = ? AND status = ? AND cancellation_requested = 0`;
  const result = await env.DB.prepare(sql).bind(...values, id, expectedStatus).run();
  return (result.meta.changes || 0) > 0;
}

async function findEvent(env: Env, id: string) {
  return await env.DB.prepare("SELECT * FROM events WHERE id = ? OR legacy_event_id = ? LIMIT 1")
    .bind(id, id).first<EventRow>();
}

async function isOwner(user: AuthUser, env: Env, row: EventRow) {
  const owners = await legacyOwnerIds(user, env);
  return owners.includes(row.owner_id) || (!!row.legacy_owner_id && owners.includes(row.legacy_owner_id));
}

function eventHistory(row: EventRow) {
  return parseJson<Array<{ at: string; action: string; note?: string }>>(row.history_json, []);
}

function adminRecordId(email: string) {
  let hash = 2166136261;
  for (const char of normalizeEmail(email)) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return "adm_" + (hash >>> 0).toString(16);
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (method === "GET" && path === "/api/_healthcheck") {
    return response({ message: "Success", service: "eventara-budaya-api", storage: "cloudflare-d1-google-drive-links" });
  }

  const user = await authenticate(request, env);

  if (method === "GET" && path === "/api/public/events") {
    const today = jakartaToday();
    const rows = (await allEvents(env)).filter(row =>
      row.status === "published" && (!row.end_date || row.end_date >= today)
    );
    const locatedRows = await resolveRowsWithMapCoordinates(rows, env);
    return response({ events: await Promise.all(locatedRows.map(row => toEvent(row, url.origin, env))) });
  }

  if (method === "GET" && path === "/api/public/promotions/premium") {
    const timestamp = now();
    const today = jakartaToday();
    const result = await env.DB.prepare(
      `SELECT e.*, p.poster_url AS premium_poster_url,
              p.starts_at AS premium_starts_at, p.ends_at AS premium_ends_at,
              p.position AS premium_position
       FROM premium_promotions p
       INNER JOIN events e ON e.id = p.event_id
       WHERE p.enabled = 1
         AND p.starts_at <= ?
         AND p.ends_at > ?
         AND e.status = 'published'
         AND (e.end_date = '' OR e.end_date >= ?)
       ORDER BY p.position ASC, p.updated_at DESC
       LIMIT 5`
    ).bind(timestamp, timestamp, today).all<Record<string, unknown>>();
    const promotions = await Promise.all((result.results || []).map(async row => ({
      id: String(row.id || ""),
      event: await toEvent(row as unknown as EventRow, url.origin, env),
      posterUrl: drivePosterUrl(String(row.premium_poster_url || "")),
      startsAt: String(row.premium_starts_at || ""),
      endsAt: String(row.premium_ends_at || ""),
      position: Number(row.premium_position || 0),
    })));
    return response({ promotions: promotions.filter(item => item.posterUrl) });
  }

  if (method === "GET" && path === "/api/public/promotions/go") {
    const settings = await getGoPackageSettings(env);
    if (!settings.enabled) return response({ events: [] });
    const timestamp = now();
    const today = jakartaToday();
    const result = await env.DB.prepare(
      `SELECT e.* FROM go_promotions g
       INNER JOIN events e ON e.id = g.event_id
       WHERE g.enabled = 1 AND g.starts_at <= ? AND g.ends_at > ?
         AND e.status = 'published' AND (e.end_date = '' OR e.end_date >= ?)
       ORDER BY g.position ASC, g.updated_at DESC LIMIT ?`
    ).bind(timestamp, timestamp, today, settings.maxActivePromotions).all<EventRow>();
    return response({ events: await Promise.all((result.results || []).map(row => toEvent(row, url.origin, env))) });
  }

  if (method === "GET" && path === "/api/public/events/archive") {
    const today = jakartaToday();
    const rows = (await allEvents(env)).filter(row =>
      row.status === "cancelled" || (row.status === "published" && !!row.end_date && row.end_date < today)
    ).sort((a, b) => String(b.end_date || "").localeCompare(String(a.end_date || "")));
    return response({ events: await Promise.all(rows.map(row => toEvent(row, url.origin, env))) });
  }

  const organizerAvatarMatch = path.match(/^\/api\/public\/organizers\/([^/]+)\/profile$/);
  if (method === "GET" && organizerAvatarMatch) {
    const id = decodeURIComponent(organizerAvatarMatch[1]);
    const profile = await env.DB.prepare(
      "SELECT id, owner_id, legacy_owner_id, avatar_url, avatar_data_url FROM organizer_profiles WHERE id = ? OR owner_id = ? OR legacy_owner_id = ? LIMIT 1"
    ).bind(id, id, id).first<ProfileRow>();
    if (!profile) return failure("Profil penyelenggara tidak ditemukan.", 404);
    const ownerIds = [profile.owner_id, profile.legacy_owner_id || profile.id];
    const publishedEvent = await env.DB.prepare(
      "SELECT id FROM events WHERE (owner_id IN (?, ?) OR legacy_owner_id IN (?, ?)) AND status = 'published' LIMIT 1"
    ).bind(...ownerIds, ...ownerIds).first<{ id: string }>();
    if (!publishedEvent) return failure("Profil publik tersedia setelah acara pertama disetujui.", 404);
    return response({ avatarUrl: profile.avatar_url || "", avatarDataUrl: profile.avatar_data_url || "" }, 200, {
      "Cache-Control": "public, max-age=300, stale-while-revalidate=600",
    });
  }

  const organizerMatch = path.match(/^\/api\/public\/organizers\/([^/]+)$/);
  if (method === "GET" && organizerMatch) {
    const id = decodeURIComponent(organizerMatch[1]);
    const profile = await env.DB.prepare(
      "SELECT * FROM organizer_profiles WHERE id = ? OR owner_id = ? OR legacy_owner_id = ? LIMIT 1"
    ).bind(id, id, id).first<ProfileRow>();
    if (!profile) return failure("Profil penyelenggara tidak ditemukan.", 404);
    const events = (await allEvents(env)).filter(row =>
      (row.owner_id === id || row.legacy_owner_id === id) && row.status === "published"
    );
    if (!events.length) return failure("Profil publik tersedia setelah acara pertama disetujui.", 404);
    return response({ profile: toProfile(profile), events: await Promise.all(events.map(row => toEvent(row, url.origin, env))) });
  }

  if (method === "GET" && path === "/api/access/me") {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    return response({ role: await recordUserLogin(user, env) });
  }

  if (method === "POST" && path === "/api/organizer/profile") {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const body = await readBody(request);
    const displayName = textValue(body.displayName, 120);
    if (!displayName) return failure("Nama tampilan penyelenggara wajib diisi.", 400);
    const existing = await allProfilesFor(user, env);
    const ids = await legacyOwnerIds(user, env);
    const legacyId = ids.find(id => id !== user.subject) || existing?.legacy_owner_id || "";
    const id = existing?.id || user.subject;
    const type = body.type === "organization" ? "organization" : "individual";
    const description = textValue(body.description, 1200);
    const city = textValue(body.city, 120);
    const website = /^https?:\/\//i.test(String(body.website || "")) ? textValue(body.website, 1000) : "";
    const socialLink = /^https?:\/\//i.test(String(body.socialLink || "")) ? textValue(body.socialLink, 1000) : "";
    const avatarUrlWasProvided = typeof body.avatarUrl === "string";
    const rawAvatarUrl = avatarUrlWasProvided ? textValue(body.avatarUrl, 1000) : "";
    const avatarUrl = avatarUrlWasProvided
      ? (rawAvatarUrl ? drivePosterUrl(rawAvatarUrl, "w320") : "")
      : (existing?.avatar_url || "");
    if (avatarUrlWasProvided && rawAvatarUrl && !avatarUrl) {
      return failure("Gunakan tautan foto profil Google Drive yang valid dan dapat diakses.", 400);
    }
    // Retain older Base64 avatars until the owner replaces or clears them with a Drive link.
    const avatarDataUrl = avatarUrlWasProvided ? "" : (existing?.avatar_data_url || "");
    const updatedAt = now();
    if (existing) {
      await env.DB.prepare(
        "UPDATE organizer_profiles SET display_name = ?, type = ?, description = ?, city = ?, website = ?, social_link = ?, avatar_url = ?, avatar_data_url = ?, owner_id = ?, legacy_owner_id = ?, updated_at = ? WHERE id = ?"
      ).bind(displayName, type, description, city, website, socialLink, avatarUrl, avatarDataUrl, user.subject, legacyId, updatedAt, id).run();
    } else {
      await env.DB.prepare(
        "INSERT INTO organizer_profiles (id, display_name, type, description, city, website, social_link, avatar_url, avatar_data_url, owner_id, legacy_owner_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
      ).bind(id, displayName, type, description, city, website, socialLink, avatarUrl, avatarDataUrl, user.subject, legacyId, updatedAt).run();
    }
    return response({ profile: { id, displayName, type, description, city, website, socialLink, avatarUrl, avatarDataUrl, ownerId: user.subject, updatedAt } });
  }

  if (method === "POST" && path === "/api/organizer/events") {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const body = await readBody(request) as EventInput;
    const profile = await allProfilesFor(user, env);
    if (!profile) return failure("Lengkapi profil penyelenggara sebelum mengajukan acara.", 400);
    const eventOrganizerName = textValue(body.organizerName, 180);
    if (!eventOrganizerName) return failure("Nama pihak penyelenggara acara wajib diisi.", 400);
    let fields = cleanEvent(body);
    fields = await resolveEventLocationFields(fields, String(fields.map_link || ''), env);
    if (!fields.title) return failure("Nama acara wajib diisi.", 400);
    const status = body.status === "pending" ? "pending" : "draft";
    const hasPosterGallery = Object.prototype.hasOwnProperty.call(body, "posterGallery");
    const galleryResult = hasPosterGallery
      ? await normalizePosterGallery(body.posterGallery)
      : { items: [] as StoredPoster[], error: "" };
    if (galleryResult.error) return failure(galleryResult.error, 400);
    const posterPathFromLink = body.posterUrl ? drivePosterUrl(textValue(body.posterUrl, 1000)) : "";
    if (body.posterUrl && !posterPathFromLink && !galleryResult.items.length) {
      return failure("Tautan poster lama tidak valid. Unggah ulang gambar acara.", 400);
    }
    const posterPath = galleryResult.items[0]?.url || posterPathFromLink;
    if (status === "pending") {
      const validationError = submissionValidationError(fields, galleryResult.items.length ? "gallery" : posterPath);
      if (validationError) return failure(validationError, 400);
    }
    const submissionKey = textValue(body.submissionKey, 100);
    if (submissionKey && !/^[A-Za-z0-9_-]{16,100}$/.test(submissionKey)) {
      return failure("Kunci pengajuan tidak valid. Muat ulang formulir lalu coba lagi.", 400);
    }
    if (submissionKey) {
      const previous = await env.DB.prepare(
        "SELECT id, status FROM events WHERE owner_id = ? AND submission_key = ? LIMIT 1"
      ).bind(user.subject, submissionKey).first<{ id: string; status: string }>();
      if (previous) return response({ id: previous.id, status: previous.status, duplicate: true });
    }
    const id = "evt_" + crypto.randomUUID().replace(/-/g, "");
    const timestamp = now();
    const ids = await legacyOwnerIds(user, env);
    try {
      await insertEvent(env, {
        id, legacy_event_id: null, owner_id: user.subject, legacy_owner_id: ids.find(value => value !== user.subject) || null,
        organizer_name: eventOrganizerName, publisher_name: profile.display_name, ...fields,
        poster_path: posterPath,
        poster_name: galleryResult.items[0]?.name || textValue(body.posterName, 200) || "Poster acara",
        poster_content_type: galleryResult.items[0]?.contentType || (posterPath ? "image/*" : ""),
        poster_gallery_json: JSON.stringify(galleryResult.items),
        responsibility_letter_path: "", status, admin_note: "",
        created_at: timestamp, updated_at: timestamp, published_at: "",
        cancellation_requested: 0, cancellation_reason: "", cancellation_requested_at: "",
        cancellation_admin_note: "", cancelled_at: "",
        history_json: JSON.stringify([{ at: timestamp, action: status === "pending" ? "Pengajuan dikirim" : "Draf dibuat" }]),
        submission_key: submissionKey,
      });
    } catch (error) {
      if (submissionKey) {
        const previous = await env.DB.prepare(
          "SELECT id, status FROM events WHERE owner_id = ? AND submission_key = ? LIMIT 1"
        ).bind(user.subject, submissionKey).first<{ id: string; status: string }>();
        if (previous) return response({ id: previous.id, status: previous.status, duplicate: true });
      }
      throw error;
    }
    return response({ id, status, duplicate: false });
  }

  const organizerEventMatch = path.match(/^\/api\/organizer\/events\/([^/]+)$/);
  if (method === "PUT" && organizerEventMatch) {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const id = decodeURIComponent(organizerEventMatch[1]);
    const existing = await findEvent(env, id);
    if (!existing || !(await isOwner(user, env, existing))) return failure("Acara tidak ditemukan pada akun ini.", 404);
    if (["archived", "cancelled", "rejected", "deleted"].includes(existing.status)) {
      return failure("Acara dengan status ini tidak dapat diubah oleh penyelenggara. Hubungi administrator bila diperlukan.", 409);
    }
    const body = await readBody(request) as EventInput;
    const profile = await allProfilesFor(user, env);
    if (!profile) return failure("Profil penyelenggara tidak ditemukan.", 400);
    const eventOrganizerName = textValue(body.organizerName ?? existing.organizer_name, 180);
    if (!eventOrganizerName) return failure("Nama pihak penyelenggara acara wajib diisi.", 400);
    let fields = cleanEvent(body);
    fields = await resolveEventLocationFields(fields, String(fields.map_link || ''), env, existing);
    // Preserve legacy data when a client no longer submits these retired/optional fields.
    if (!Object.prototype.hasOwnProperty.call(body, "culturalRelevance")) fields.cultural_relevance = existing.cultural_relevance || "";
    if (!Object.prototype.hasOwnProperty.call(body, "contactName")) fields.contact_name = existing.contact_name || "";
    if (!Object.prototype.hasOwnProperty.call(body, "contactWhatsapp")) fields.contact_whatsapp = existing.contact_whatsapp || "";
    if (!Object.prototype.hasOwnProperty.call(body, "contactInfo")) fields.contact_info = existing.contact_info || "";
    if (!Object.prototype.hasOwnProperty.call(body, "contactAlternative")) fields.contact_alternative = existing.contact_alternative || "";
    if (!Object.prototype.hasOwnProperty.call(body, "ticketTypes")) fields.ticket_types_json = existing.ticket_types_json || "[]";
    if (!Object.prototype.hasOwnProperty.call(body, "ticketTypes")) fields.ticket_price = existing.ticket_price || "";
    if (!fields.title) return failure("Nama acara wajib diisi.", 400);
    const hasPosterGallery = Object.prototype.hasOwnProperty.call(body, "posterGallery");
    const galleryResult = hasPosterGallery
      ? await normalizePosterGallery(body.posterGallery)
      : { items: parseJson<StoredPoster[]>(existing.poster_gallery_json, []), error: "" };
    if (galleryResult.error) return failure(galleryResult.error, 400);
    const submittedPosterPath = body.posterUrl ? drivePosterUrl(textValue(body.posterUrl, 1000)) : "";
    if (body.posterUrl && !submittedPosterPath && !galleryResult.items.length) {
      return failure("Tautan poster lama tidak valid. Unggah ulang gambar acara.", 400);
    }
    const posterPath = hasPosterGallery
      ? (galleryResult.items[0]?.url || "")
      : (submittedPosterPath || existing.poster_path || "");
    const hasPoster = galleryResult.items.length > 0 || !!posterPath;
    if (body.status === "pending" && (!fields.start_date || !fields.end_date || !fields.venue || !hasPoster)) {
      return failure("Poster acara, tanggal, dan lokasi wajib dilengkapi untuk pengajuan.", 400);
    }
    const timestamp = now();
    const resubmittingPublished = existing.status === "published";
    const status = resubmittingPublished ? "pending"
      : body.status === "pending" ? "pending"
      : existing.status === "revision" ? "revision"
      : body.status === "draft" ? "draft" : existing.status;
    if (status === "pending") {
      const validationError = submissionValidationError(fields, hasPoster ? "gallery" : "");
      if (validationError) return failure(validationError, 400);
    }
    const history = eventHistory(existing);
    history.push({
      at: timestamp,
      action: resubmittingPublished
        ? "Perubahan acara terbit diajukan untuk verifikasi ulang"
        : status === "pending" ? "Pengajuan dikirim ulang" : "Draf diperbarui",
    });
    if (String(existing.organizer_name || "").trim() !== eventOrganizerName) {
      history.push({ at: timestamp, action: "Nama penyelenggara acara diperbarui", note: eventOrganizerName });
    }
    const ids = await legacyOwnerIds(user, env);
    const ok = await updateEvent(env, existing.id, {
      ...fields, owner_id: user.subject, legacy_owner_id: existing.legacy_owner_id || (existing.owner_id !== user.subject ? existing.owner_id : ids.find(value => value !== user.subject) || null),
      organizer_name: eventOrganizerName, publisher_name: existing.publisher_name || profile.display_name, poster_path: posterPath,
      poster_name: hasPosterGallery
        ? (galleryResult.items[0]?.name || textValue(body.posterName, 200) || "Poster acara")
        : submittedPosterPath ? (textValue(body.posterName, 200) || "Poster acara") : existing.poster_name,
      poster_content_type: hasPosterGallery
        ? (galleryResult.items[0]?.contentType || "")
        : submittedPosterPath ? "image/*" : existing.poster_content_type,
      poster_gallery_json: JSON.stringify(galleryResult.items),
      responsibility_letter_path: existing.responsibility_letter_path || "",
      status, admin_note: resubmittingPublished
        ? "Perubahan acara menunggu verifikasi ulang administrator."
        : status === "pending" && existing.status === "revision" ? "" : existing.admin_note,
      updated_at: timestamp, history_json: JSON.stringify(history.slice(-40)),
    });
    if (!ok) return failure("Perubahan acara gagal disimpan.", 500);
    return response({ id, status });
  }

  const cancelRequestMatch = path.match(/^\/api\/organizer\/events\/([^/]+)\/cancel-request$/);
  if (method === "POST" && cancelRequestMatch) {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const id = decodeURIComponent(cancelRequestMatch[1]);
    const existing = await findEvent(env, id);
    if (!existing || !(await isOwner(user, env, existing))) return failure("Acara tidak ditemukan pada akun ini.", 404);
    if (existing.status !== "published" || existing.cancellation_requested) return failure("Acara ini tidak dapat diajukan pembatalannya.", 400);
    const body = await readBody(request);
    const reason = textValue(body.reason, 1500);
    if (reason.length < 10) return failure("Jelaskan alasan pembatalan minimal 10 karakter.", 400);
    const timestamp = now();
    const history = eventHistory(existing);
    history.push({ at: timestamp, action: "Penyelenggara mengajukan pembatalan", note: reason });
    const ok = await updateEvent(env, existing.id, {
      status: "published", cancellation_requested: 1, cancellation_reason: reason,
      cancellation_requested_at: timestamp, updated_at: timestamp,
      history_json: JSON.stringify(history.slice(-40)),
    });
    if (!ok) return failure("Pengajuan pembatalan gagal disimpan.", 500);
    return response({ id, status: "cancellation_requested" });
  }

  if (method === "POST" && path === "/api/admin/users") {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const denied = await requireRole(user, env, "superadmin");
    if (denied) return denied;
    const body = await readBody(request);
    const email = normalizeEmail(textValue(body.email, 254));
    const action = body.action;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return failure("Alamat email admin tidak valid.", 400);
    if (action !== "grant" && action !== "revoke") return failure("Tindakan pengelolaan admin tidak valid.", 400);
    if (user.email === email) return failure("Superadmin tidak perlu menambahkan dirinya sendiri sebagai admin.", 400);
    if (emailList(env.EVENTARA_SUPERADMIN_EMAILS).includes(email)) return failure("Akun superadmin tidak dapat dikelola sebagai admin biasa.", 400);
    const id = adminRecordId(email);
    const existing = await env.DB.prepare("SELECT * FROM admins WHERE id = ?").bind(id).first<Record<string, unknown>>();
    const timestamp = now();
    if (action === "grant") {
      if (existing) {
        await env.DB.prepare("UPDATE admins SET active = 1, updated_at = ?, granted_by = ? WHERE id = ?")
          .bind(timestamp, user.email, id).run();
      } else {
        await env.DB.prepare("INSERT INTO admins (id, email, active, created_at, updated_at, granted_by, revoked_by) VALUES (?, ?, 1, ?, ?, ?, '')")
          .bind(id, email, timestamp, timestamp, user.email).run();
      }
    } else {
      if (!existing) return failure("Akun admin tidak ditemukan.", 404);
      await env.DB.prepare("UPDATE admins SET active = 0, updated_at = ?, revoked_by = ? WHERE id = ?")
        .bind(timestamp, user.email, id).run();
    }
    await audit(env, user, action === "grant" ? "admin_granted" : "admin_revoked", email);
    return response({ email, active: action === "grant" });
  }

  const cancellationMatch = path.match(/^\/api\/admin\/events\/([^/]+)\/cancellation$/);
  if (method === "POST" && cancellationMatch) {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const denied = await requireRole(user, env);
    if (denied) return denied;
    const body = await readBody(request);
    const action = String(body.action || "");
    const note = textValue(body.note, 1500);
    if (!["approve", "reject", "direct"].includes(action)) return failure("Tindakan pembatalan tidak valid.", 400);
    if (note.length < 5) return failure("Alasan atau catatan admin wajib diisi minimal 5 karakter.", 400);
    const existing = await findEvent(env, decodeURIComponent(cancellationMatch[1]));
    if (!existing) return failure("Acara tidak ditemukan.", 404);
    if ((action === "approve" || action === "reject") && !existing.cancellation_requested) return failure("Tidak ada permohonan pembatalan yang menunggu keputusan.", 400);
    if (action === "direct" && existing.status !== "published") return failure("Admin hanya dapat membatalkan acara yang sedang diterbitkan.", 400);
    const timestamp = now();
    const cancelled = action !== "reject";
    const history = eventHistory(existing);
    history.push({ at: timestamp, action: action === "approve" ? "Pembatalan disetujui admin" : action === "direct" ? "Acara dibatalkan langsung oleh admin" : "Permohonan pembatalan ditolak", note });
    const ok = await updateEvent(env, existing.id, {
      status: cancelled ? "cancelled" : "published", cancellation_requested: 0,
      cancellation_admin_note: note, updated_at: timestamp,
      cancelled_at: cancelled ? timestamp : "",
      history_json: JSON.stringify(history.slice(-40)),
    });
    if (!ok) return failure("Status pembatalan gagal disimpan.", 500);
    await audit(env, user, action === "reject" ? "event_cancellation_rejected" : "event_cancelled", existing.id, note);
    return response({ id: existing.id, status: cancelled ? "cancelled" : "published" });
  }

  const reviewMatch = path.match(/^\/api\/admin\/events\/([^/]+)\/review$/);
  if (method === "POST" && reviewMatch) {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const denied = await requireRole(user, env);
    if (denied) return denied;
    const id = decodeURIComponent(reviewMatch[1]);
    const body = await readBody(request);
    const action = String(body.action || "");
    const note = textValue(body.note, 1500);
    if (!["approve", "revision", "reject"].includes(action)) return failure("Keputusan admin tidak valid.", 400);
    if ((action === "revision" || action === "reject") && !note) return failure("Catatan wajib untuk revisi atau penolakan.", 400);
    const existing = await findEvent(env, id);
    if (!existing) return failure("Pengajuan tidak ditemukan.", 404);
    if (existing.status !== "pending") {
      return failure("Hanya pengajuan yang menunggu verifikasi yang dapat diproses. Muat ulang antrean admin.", 409);
    }
    if (action === "approve" && !textValue(existing.organizer_name, 180)) {
      return failure("Nama penyelenggara acara belum dicantumkan. Minta revisi agar pengaju melengkapinya sebelum acara diterbitkan.", 409);
    }
    const timestamp = now();
    const status = action === "approve" ? "published" : action === "revision" ? "revision" : "rejected";
    const history = eventHistory(existing);
    history.push({ at: timestamp, action: action === "approve" ? "Disetujui dan diterbitkan" : action === "revision" ? "Perlu revisi" : "Ditolak", note });
    const ok = await updateEventIfStatus(env, existing.id, "pending", {
      status, admin_note: note, updated_at: timestamp,
      published_at: action === "approve" ? timestamp : existing.published_at,
      published_by_name: action === "approve" ? (user.name || user.email) : (existing.published_by_name || ""),
      published_by_email: action === "approve" ? user.email : (existing.published_by_email || ""),
      history_json: JSON.stringify(history.slice(-40)),
    });
    if (!ok) return failure("Pengajuan baru saja diproses oleh administrator lain. Muat ulang antrean.", 409);
    await audit(env, user, "event_" + action, id, "Status: " + status);
    return response({ id, status });
  }

  if (method === "GET" && path === "/api/organizer/me") {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const [profile, rows, role] = await Promise.all([
      allProfilesFor(user, env), eventsForOwner(user, env), recordUserLogin(user, env),
    ]);
    return response({
      user: { userId: user.subject, email: user.email, name: user.name },
      role,
      profile: profile ? toProfile(profile) : null,
      events: await Promise.all(rows.filter(row => row.status !== "deleted").map(row => toEvent(row, url.origin, env))),
    });
  }

  if (method === "GET" && path === "/api/admin/events") {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const denied = await requireRole(user, env);
    if (denied) return denied;
    const rows = await allEvents(env);
    return response({ events: await Promise.all(rows.map(row => toEvent(row, url.origin, env))) });
  }

  if (method === "GET" && path === "/api/admin/promotions/premium") {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const denied = await requireRole(user, env, "superadmin");
    if (denied) return denied;
    const [eventRows, promotionRows] = await Promise.all([
      allEvents(env),
      env.DB.prepare("SELECT event_id, poster_url, starts_at, ends_at, enabled, position, created_at, updated_at FROM premium_promotions ORDER BY updated_at DESC")
        .all<Record<string, unknown>>(),
    ]);
    const events = await Promise.all(eventRows.filter(row => row.status === "published").map(row => toEvent(row, url.origin, env)));
    const promotions = (promotionRows.results || []).map(row => ({
      eventId: String(row.event_id || ""),
      posterUrl: drivePosterUrl(String(row.poster_url || "")),
      startsAt: String(row.starts_at || ""),
      endsAt: String(row.ends_at || ""),
      enabled: Boolean(row.enabled),
      position: Number(row.position || 0),
      createdAt: String(row.created_at || ""),
      updatedAt: String(row.updated_at || ""),
    }));
    return response({ events, promotions });
  }

  const premiumMatch = path.match(/^\/api\/admin\/events\/([^/]+)\/premium$/);
  if (method === "POST" && premiumMatch) {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const denied = await requireRole(user, env, "superadmin");
    if (denied) return denied;
    const id = decodeURIComponent(premiumMatch[1]);
    const existing = await findEvent(env, id);
    if (!existing) return failure("Acara tidak ditemukan.", 404);
    const body = await readBody(request);
    const enabled = body.enabled !== false;
    const timestamp = now();
    if (!enabled) {
      const result = await env.DB.prepare(
        "UPDATE premium_promotions SET enabled = 0, updated_at = ?, created_by = ? WHERE event_id = ?"
      ).bind(timestamp, user.email, existing.id).run();
      if ((result.meta.changes || 0) < 1) return failure("Promosi Premium untuk acara ini tidak ditemukan.", 404);
      await audit(env, user, "premium_promotion_disabled", existing.id, existing.title);
      return response({ eventId: existing.id, enabled: false });
    }
    if (existing.status !== "published") return failure("Hanya acara yang sudah diterbitkan dapat dipromosikan.", 409);
    const rawPosterUrl = textValue(body.posterUrl, 1000);
    const posterUrl = drivePosterUrl(rawPosterUrl);
    if (!posterUrl) return failure("Gunakan tautan poster Google Drive yang valid dan dapat diakses.", 400);
    const startsAtValue = textValue(body.startsAt, 64);
    const endsAtValue = textValue(body.endsAt, 64);
    const startsAtTime = Date.parse(startsAtValue);
    const endsAtTime = Date.parse(endsAtValue);
    if (!Number.isFinite(startsAtTime) || !Number.isFinite(endsAtTime)) {
      return failure("Tanggal mulai dan berakhir promosi wajib diisi dengan benar.", 400);
    }
    if (endsAtTime <= startsAtTime) return failure("Masa promosi harus berakhir setelah waktu mulai.", 400);
    const startsAt = new Date(startsAtTime).toISOString();
    const endsAt = new Date(endsAtTime).toISOString();
    const overlappingPromotions = await env.DB.prepare(
      `SELECT COUNT(*) AS total
       FROM premium_promotions p
       INNER JOIN events e ON e.id = p.event_id
       WHERE p.event_id != ?
         AND p.enabled = 1
         AND p.starts_at < ?
         AND p.ends_at > ?
         AND e.status = 'published'
         AND (e.end_date = '' OR e.end_date >= ?)`
    ).bind(existing.id, endsAt, startsAt, jakartaToday()).first<{ total: number }>();
    if (Number(overlappingPromotions?.total || 0) >= 5) {
      return failure("Maksimal 5 promosi Premium dapat aktif pada waktu yang sama. Nonaktifkan atau atur ulang masa promosi lain.", 409);
    }
    await env.DB.prepare(
      `INSERT INTO premium_promotions
        (event_id, poster_url, starts_at, ends_at, enabled, position, created_at, updated_at, created_by)
       VALUES (?, ?, ?, ?, 1, 0, ?, ?, ?)
       ON CONFLICT(event_id) DO UPDATE SET
         poster_url = excluded.poster_url,
         starts_at = excluded.starts_at,
         ends_at = excluded.ends_at,
         enabled = 1,
         updated_at = excluded.updated_at,
         created_by = excluded.created_by`
    ).bind(existing.id, rawPosterUrl, startsAt, endsAt, timestamp, timestamp, user.email).run();
    await audit(env, user, "premium_promotion_enabled", existing.id, existing.title + " | " + startsAt + " - " + endsAt);
    return response({ eventId: existing.id, enabled: true, startsAt, endsAt });
  }
  if (method === "GET" && path === "/api/admin/promotions/go") {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const denied = await requireRole(user, env, "superadmin");
    if (denied) return denied;
    const [eventRows, promotionRows, settings] = await Promise.all([
      allEvents(env),
      env.DB.prepare("SELECT event_id, starts_at, ends_at, enabled, position, created_at, updated_at FROM go_promotions ORDER BY position ASC, updated_at DESC").all<Record<string, unknown>>(),
      getGoPackageSettings(env),
    ]);
    const events = await Promise.all(eventRows.filter(row => row.status === "published").map(row => toEvent(row, url.origin, env)));
    const promotions = (promotionRows.results || []).map(row => ({
      eventId: String(row.event_id || ""),
      startsAt: String(row.starts_at || ""),
      endsAt: String(row.ends_at || ""),
      enabled: Boolean(row.enabled),
      position: Number(row.position || 0),
      createdAt: String(row.created_at || ""),
      updatedAt: String(row.updated_at || ""),
    }));
    return response({ events, promotions, settings });
  }

  if (method === "POST" && path === "/api/admin/promotions/go/settings") {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const denied = await requireRole(user, env, "superadmin");
    if (denied) return denied;
    const body = await readBody(request);
    if (typeof body.enabled !== "boolean") return failure("Status Paket Go wajib ditentukan.", 400);
    const maxActivePromotions = Number(body.maxActivePromotions);
    const maxDurationDays = Number(body.maxDurationDays);
    if (!Number.isInteger(maxActivePromotions) || maxActivePromotions < 1 || maxActivePromotions > 10) {
      return failure("Jumlah slot aktif Paket Go harus antara 1 dan 10.", 400);
    }
    if (!Number.isInteger(maxDurationDays) || maxDurationDays < 0 || maxDurationDays > 3650) {
      return failure("Batas masa tayang harus antara 0 dan 3.650 hari. Isi 0 untuk tanpa batas tambahan.", 400);
    }
    const timestamp = now();
    await env.DB.prepare(
      `INSERT INTO go_package_settings
        (id, enabled, max_active_promotions, max_duration_days, updated_at, updated_by)
       VALUES (1, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         enabled = excluded.enabled,
         max_active_promotions = excluded.max_active_promotions,
         max_duration_days = excluded.max_duration_days,
         updated_at = excluded.updated_at,
         updated_by = excluded.updated_by`
    ).bind(body.enabled ? 1 : 0, maxActivePromotions, maxDurationDays, timestamp, user.email).run();
    const settings = await getGoPackageSettings(env);
    await audit(env, user, "go_package_settings_updated", "go_package", JSON.stringify(settings));
    return response({ settings });
  }

  const goMatch = path.match(/^\/api\/admin\/events\/([^/]+)\/go$/);
  if (method === "POST" && goMatch) {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const denied = await requireRole(user, env, "superadmin");
    if (denied) return denied;
    const id = decodeURIComponent(goMatch[1]);
    const existing = await findEvent(env, id);
    if (!existing) return failure("Acara tidak ditemukan.", 404);
    const body = await readBody(request);
    const timestamp = now();
    if (body.enabled === false) {
      const result = await env.DB.prepare("UPDATE go_promotions SET enabled = 0, updated_at = ?, created_by = ? WHERE event_id = ?")
        .bind(timestamp, user.email, existing.id).run();
      if ((result.meta.changes || 0) < 1) return failure("Promosi Go untuk acara ini tidak ditemukan.", 404);
      await audit(env, user, "go_promotion_disabled", existing.id, existing.title);
      return response({ eventId: existing.id, enabled: false });
    }

    const settings = await getGoPackageSettings(env);
    if (!settings.enabled) return failure("Paket Go sedang dinonaktifkan oleh Superadmin.", 409);
    if (existing.status !== "published") return failure("Hanya acara yang sudah diterbitkan dapat dipromosikan.", 409);

    const startsAtTime = Date.parse(textValue(body.startsAt, 64));
    const endsAtTime = Date.parse(textValue(body.endsAt, 64));
    if (!Number.isFinite(startsAtTime) || !Number.isFinite(endsAtTime) || endsAtTime <= startsAtTime) {
      return failure("Masa promosi Go harus memiliki tanggal mulai dan akhir yang valid.", 400);
    }
    if (settings.maxDurationDays > 0 && endsAtTime - startsAtTime > settings.maxDurationDays * 86400000) {
      return failure("Masa tayang Paket Go melebihi batas " + settings.maxDurationDays + " hari yang ditetapkan Superadmin.", 400);
    }

    const positionValue = body.position === undefined || body.position === null || body.position === ""
      ? null
      : Number(body.position);
    if (positionValue !== null && (!Number.isInteger(positionValue) || positionValue < 0 || positionValue > 99)) {
      return failure("Prioritas Paket Go harus berupa angka bulat antara 0 dan 99.", 400);
    }
    const previous = await env.DB.prepare("SELECT position FROM go_promotions WHERE event_id = ?")
      .bind(existing.id).first<{ position: number }>();
    const position = positionValue === null ? Number(previous?.position || 0) : positionValue;

    const startsAt = new Date(startsAtTime).toISOString();
    const endsAt = new Date(endsAtTime).toISOString();
    const overlappingPromotions = await env.DB.prepare(
      `SELECT COUNT(*) AS total
       FROM go_promotions g
       INNER JOIN events e ON e.id = g.event_id
       WHERE g.event_id != ?
         AND g.enabled = 1
         AND g.starts_at < ?
         AND g.ends_at > ?
         AND e.status = 'published'
         AND (e.end_date = '' OR e.end_date >= ?)`
    ).bind(existing.id, endsAt, startsAt, jakartaToday()).first<{ total: number }>();
    if (Number(overlappingPromotions?.total || 0) >= settings.maxActivePromotions) {
      return failure("Slot Paket Go penuh. Maksimal " + settings.maxActivePromotions + " promosi dapat berjalan bersamaan pada periode tersebut.", 409);
    }

    await env.DB.prepare(
      `INSERT INTO go_promotions (event_id, starts_at, ends_at, enabled, position, created_at, updated_at, created_by)
       VALUES (?, ?, ?, 1, ?, ?, ?, ?)
       ON CONFLICT(event_id) DO UPDATE SET starts_at = excluded.starts_at, ends_at = excluded.ends_at,
       enabled = 1, position = excluded.position, updated_at = excluded.updated_at, created_by = excluded.created_by`
    ).bind(existing.id, startsAt, endsAt, position, timestamp, timestamp, user.email).run();
    await audit(env, user, "go_promotion_enabled", existing.id, existing.title + " | " + startsAt + " - " + endsAt + " | Prioritas " + position);
    return response({ eventId: existing.id, enabled: true, startsAt, endsAt, position });
  }

  const archiveMatch = path.match(/^\/api\/admin\/events\/([^/]+)\/archive$/);
  if (method === "POST" && archiveMatch) {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const denied = await requireRole(user, env);
    if (denied) return denied;
    const id = decodeURIComponent(archiveMatch[1]);
    const existing = await findEvent(env, id);
    if (!existing) return failure("Acara tidak ditemukan.", 404);
    if (existing.status === "archived") return failure("Acara sudah berada di arsip.", 409);
    if (existing.status === "deleted") return failure("Pulihkan acara dari tempat sampah sebelum mengarsipkannya.", 409);
    if (existing.cancellation_requested) return failure("Selesaikan permohonan pembatalan sebelum mengarsipkan acara.", 409);
    const body = await readBody(request);
    const note = textValue(body.note, 500);
    if (note.length < 5) return failure("Alasan pengarsipan wajib diisi minimal 5 karakter.", 400);
    const timestamp = now();
    const history = eventHistory(existing);
    history.push({ at: timestamp, action: "Diarsipkan oleh admin", note });
    const ok = await updateEventIfStatus(env, existing.id, existing.status, {
      status: "archived",
      archived_from_status: existing.status,
      archived_at: timestamp,
      archived_by: user.email,
      archive_note: note,
      updated_at: timestamp,
      history_json: JSON.stringify(history.slice(-40)),
    });
    if (!ok) return failure("Status acara berubah sebelum pengarsipan selesai. Muat ulang daftar acara.", 409);
    await audit(env, user, "event_archived", existing.id, note);
    return response({ id, status: "archived", archivedAt: timestamp });
  }

  const restoreMatch = path.match(/^\/api\/admin\/events\/([^/]+)\/restore$/);
  if (method === "POST" && restoreMatch) {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const denied = await requireRole(user, env);
    if (denied) return denied;
    const id = decodeURIComponent(restoreMatch[1]);
    const existing = await findEvent(env, id);
    if (!existing) return failure("Acara tidak ditemukan.", 404);
    if (existing.status !== "archived") return failure("Acara ini tidak berada di arsip.", 409);
    const allowedStatuses = ["draft", "pending", "revision", "published", "rejected", "cancelled"];
    const previousStatus = allowedStatuses.includes(existing.archived_from_status)
      ? existing.archived_from_status : "published";
    const body = await readBody(request);
    const note = textValue(body.note, 500) || "Dipulihkan oleh superadmin";
    const timestamp = now();
    const history = eventHistory(existing);
    history.push({ at: timestamp, action: "Dipulihkan dari arsip", note });
    const ok = await updateEventIfStatus(env, existing.id, "archived", {
      status: previousStatus,
      archived_at: "",
      archived_by: "",
      archive_note: "",
      archived_from_status: "",
      updated_at: timestamp,
      history_json: JSON.stringify(history.slice(-40)),
    });
    if (!ok) return failure("Acara sudah berubah sebelum dipulihkan. Muat ulang arsip.", 409);
    await audit(env, user, "event_restored", existing.id, note);
    return response({ id, status: previousStatus });
  }

  const deleteMatch = path.match(new RegExp("^/api/admin/events/([^/]+)/delete$"));
  if (method === "POST" && deleteMatch) {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const denied = await requireRole(user, env);
    if (denied) return denied;
    const id = decodeURIComponent(deleteMatch[1]);
    const existing = await findEvent(env, id);
    if (!existing) return failure("Acara tidak ditemukan.", 404);
    if (existing.status === "deleted") return failure("Acara sudah berada di tempat sampah.", 409);
    if (existing.cancellation_requested) return failure("Selesaikan permohonan pembatalan sebelum memindahkan acara ke tempat sampah.", 409);
    const body = await readBody(request);
    const note = textValue(body.note, 500);
    if (note.length < 5) return failure("Alasan menghapus wajib diisi minimal 5 karakter.", 400);
    const timestamp = now();
    const history = eventHistory(existing);
    history.push({ at: timestamp, action: "Dipindahkan ke tempat sampah oleh admin", note });
    const ok = await updateEventIfStatus(env, existing.id, existing.status, {
      status: "deleted",
      deleted_from_status: existing.status,
      deleted_at: timestamp,
      deleted_by: user.email,
      delete_note: note,
      updated_at: timestamp,
      history_json: JSON.stringify(history.slice(-40)),
    });
    if (!ok) return failure("Acara berubah sebelum dipindahkan ke tempat sampah. Muat ulang daftar.", 409);
    await audit(env, user, "event_moved_to_trash", existing.id, existing.title + " | " + note);
    return response({ id, status: "deleted", deletedAt: timestamp });
  }

  const restoreDeletedMatch = path.match(new RegExp("^/api/admin/events/([^/]+)/restore-deleted$"));
  if (method === "POST" && restoreDeletedMatch) {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const denied = await requireRole(user, env);
    if (denied) return denied;
    const id = decodeURIComponent(restoreDeletedMatch[1]);
    const existing = await findEvent(env, id);
    if (!existing) return failure("Acara tidak ditemukan.", 404);
    if (existing.status !== "deleted") return failure("Acara tidak berada di tempat sampah.", 409);
    const allowedStatuses = ["draft", "pending", "revision", "published", "rejected", "cancelled", "archived"];
    const previousStatus = allowedStatuses.includes(existing.deleted_from_status) ? existing.deleted_from_status : "draft";
    const body = await readBody(request);
    const note = textValue(body.note, 500) || "Dipulihkan dari tempat sampah";
    const timestamp = now();
    const history = eventHistory(existing);
    history.push({ at: timestamp, action: "Dipulihkan dari tempat sampah", note });
    const ok = await updateEventIfStatus(env, existing.id, "deleted", {
      status: previousStatus,
      deleted_at: "",
      deleted_by: "",
      delete_note: "",
      deleted_from_status: "",
      updated_at: timestamp,
      history_json: JSON.stringify(history.slice(-40)),
    });
    if (!ok) return failure("Acara sudah berubah sebelum dipulihkan. Muat ulang tempat sampah.", 409);
    await audit(env, user, "event_restored_from_trash", existing.id, note);
    return response({ id, status: previousStatus });
  }

  const purgeMatch = path.match(new RegExp("^/api/admin/events/([^/]+)/purge$"));
  if (method === "POST" && purgeMatch) {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const denied = await requireRole(user, env, "superadmin");
    if (denied) return denied;
    const id = decodeURIComponent(purgeMatch[1]);
    const existing = await findEvent(env, id);
    if (!existing) return failure("Acara tidak ditemukan.", 404);
    if (existing.status !== "deleted") return failure("Penghapusan permanen hanya dapat dilakukan dari tempat sampah.", 409);
    const body = await readBody(request);
    const confirmation = textValue(body.confirmTitle, 200);
    const note = textValue(body.note, 500);
    if (confirmation !== existing.title) return failure("Nama acara tidak cocok. Penghapusan permanen dibatalkan.", 400);
    if (note.length < 5) return failure("Alasan penghapusan permanen wajib diisi minimal 5 karakter.", 400);
    const result = await env.DB.prepare("DELETE FROM events WHERE id = ? AND status = 'deleted'").bind(existing.id).run();
    if ((result.meta.changes || 0) < 1) return failure("Acara gagal dihapus permanen atau statusnya sudah berubah.", 409);
    await audit(env, user, "event_permanently_deleted", existing.id, existing.title + " | " + note);
    return response({ id, deleted: true, permanent: true });
  }

  if (method === "GET" && path === "/api/admin/overview") {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const denied = await requireRole(user, env, "superadmin");
    if (denied) return denied;
    const [rows, adminRows] = await Promise.all([
      allEvents(env),
      env.DB.prepare("SELECT email, active FROM admins").all<{ email: string; active: number }>(),
    ]);
    const profileCount = await env.DB.prepare("SELECT COUNT(*) AS total FROM organizer_profiles").first<{ total: number }>();
    return response({
      events: rows.filter(row => row.status !== "deleted").length,
      pending: rows.filter(row => row.status === "pending").length,
      published: rows.filter(row => row.status === "published" && (!row.end_date || row.end_date >= jakartaToday())).length,
      expired: rows.filter(row => row.status === "published" && !!row.end_date && row.end_date < jakartaToday()).length,
      revision: rows.filter(row => row.status === "revision").length,
      rejected: rows.filter(row => row.status === "rejected").length,
      cancelled: rows.filter(row => row.status === "cancelled").length,
      archived: rows.filter(row => row.status === "archived").length,
      deleted: rows.filter(row => row.status === "deleted").length,
      organizers: Number(profileCount?.total || 0),
      admins: (adminRows.results || []).filter(row => row.active).length,
    });
  }

  if (method === "GET" && path === "/api/admin/report-data") {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const denied = await requireRole(user, env, "superadmin");
    if (denied) return denied;

    const [eventRows, profiles, directoryRows, adminRows, auditRows] = await Promise.all([
      allEvents(env), allProfiles(env), allDirectoryUsers(env), allAdminRows(env), allAuditRows(env),
    ]);

    const events = await Promise.all(eventRows.map(row => toEvent(row, url.origin, env)));
    const users = directoryRows.map(row => {
      const userId = String(row.user_id || "");
      const profile = profiles.find(item => item.owner_id === userId || item.legacy_owner_id === userId);
      return {
        userId,
        email: String(row.email || ""),
        name: String(row.name || ""),
        role: String(row.role || "organizer"),
        firstSeenAt: String(row.first_seen_at || ""),
        lastLoginAt: String(row.last_login_at || ""),
        lastSeenAt: String(row.last_seen_at || ""),
        organizerName: profile?.display_name || "",
      };
    });

    const organizers = profiles.map(profile => {
      const ownerIds = [profile.owner_id, profile.legacy_owner_id || ""].filter(Boolean);
      const account = directoryRows.find(row => ownerIds.includes(String(row.user_id || "")));
      const relatedEvents = eventRows.filter(row =>
        ownerIds.includes(row.owner_id) || ownerIds.includes(String(row.legacy_owner_id || ""))
      );
      return {
        id: profile.id,
        ownerId: profile.owner_id,
        displayName: profile.display_name,
        type: profile.type,
        description: profile.description,
        city: profile.city,
        website: profile.website,
        socialLink: profile.social_link,
        email: String(account?.email || ""),
        accountName: String(account?.name || ""),
        accountRole: String(account?.role || ""),
        firstSeenAt: String(account?.first_seen_at || ""),
        updatedAt: profile.updated_at,
        totalEvents: relatedEvents.length,
        publishedEvents: relatedEvents.filter(row => row.status === "published").length,
        pendingEvents: relatedEvents.filter(row => row.status === "pending").length,
        revisionEvents: relatedEvents.filter(row => row.status === "revision").length,
        rejectedEvents: relatedEvents.filter(row => row.status === "rejected").length,
        archivedEvents: relatedEvents.filter(row => row.status === "archived").length,
        deletedEvents: relatedEvents.filter(row => row.status === "deleted").length,
      };
    });

    const admins = adminRows.map(row => ({
      email: String(row.email || ""),
      active: Boolean(row.active),
      createdAt: String(row.created_at || ""),
      updatedAt: String(row.updated_at || ""),
      grantedBy: String(row.granted_by || ""),
      revokedBy: String(row.revoked_by || ""),
    }));
    const audit = auditRows.map(row => ({
      id: String(row.id || ""),
      actorUserId: String(row.actor_user_id || ""),
      actorEmail: String(row.actor_email || ""),
      action: String(row.action || ""),
      target: String(row.target || ""),
      details: String(row.details || ""),
      createdAt: String(row.created_at || ""),
    }));

    return response({ events, users, organizers, admins, audit });
  }

  if (method === "GET" && path === "/api/admin/users") {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const denied = await requireRole(user, env, "superadmin");
    if (denied) return denied;
    const includeInactive = url.searchParams.get("includeInactive") === "true";
    const query = includeInactive
      ? "SELECT email, active, created_at, updated_at, granted_by, revoked_by FROM admins ORDER BY active DESC, email"
      : "SELECT email, active, created_at, updated_at, granted_by, revoked_by FROM admins WHERE active = 1 ORDER BY email";
    const result = await env.DB.prepare(query).all<{ email: string; active: number; created_at: string; updated_at: string; granted_by: string; revoked_by: string }>();
    return response({ admins: (result.results || []).map(row => ({
      email: row.email, active: Boolean(row.active), createdAt: row.created_at, updatedAt: row.updated_at,
      grantedBy: row.granted_by, revokedBy: row.revoked_by,
    })) });
  }

  if (method === "GET" && path === "/api/admin/audit") {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const denied = await requireRole(user, env, "superadmin");
    if (denied) return denied;
    const result = await env.DB.prepare("SELECT * FROM admin_audit ORDER BY created_at DESC LIMIT 100").all();
    const entries = (result.results || []).map((row: Record<string, unknown>) => ({
      id: row.id, actorUserId: row.actor_user_id, actorEmail: row.actor_email,
      action: row.action, target: row.target, details: row.details, createdAt: row.created_at,
    }));
    return response({ entries });
  }

  // All current read and write routes are implemented above.

  return failure("Endpoint tidak ditemukan.", 404);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const headers = cors(request, env);
    if (request.method.toUpperCase() === "OPTIONS") return new Response(null, { status: 204, headers });
    try {
      const result = await route(request, env);
      headers.forEach((value, key) => result.headers.set(key, value));
      return result;
    } catch (error) {
      // Do not leak SQL, tokens, or internal exception details to clients.
      return failure("Terjadi kesalahan pada layanan Eventara.", 500);
    }
  },
};
