import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";

interface Env {
  DB: D1Database;
  MEDIA: R2Bucket;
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
};

type Role = "superadmin" | "admin" | "organizer" | "visitor";

type EventRow = {
  id: string; legacy_event_id: string | null; owner_id: string; legacy_owner_id?: string | null;
  organizer_name: string; title: string; category: string; description: string;
  cultural_relevance: string; supporting_links_json: string; format: string;
  start_date: string; end_date: string; start_time: string; end_time: string;
  venue: string; address: string; district: string; map_link: string;
  latitude: number | null; longitude: number | null; ticket_type: string;
  ticket_price: string; ticket_link: string; registration_info: string;
  responsibility_letter_name: string; poster_path: string; poster_name: string;
  poster_content_type: string; responsibility_letter_path: string; status: string;
  admin_note: string; created_at: string; updated_at: string; published_at: string;
  cancellation_requested: number; cancellation_reason: string;
  cancellation_requested_at: string; cancellation_admin_note: string;
  cancelled_at: string; history_json: string;
};

type ProfileRow = {
  id: string; display_name: string; type: string; description: string; city: string;
  website: string; social_link: string; owner_id: string; legacy_owner_id?: string | null;
  updated_at: string;
};

const jwksByUrl = new Map<string, ReturnType<typeof createRemoteJWKSet>>();
const now = () => new Date().toISOString();
const jakartaToday = () => new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date());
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
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  });
  if (allowed.includes(origin)) headers.set("Access-Control-Allow-Origin", origin);
  return headers;
}

function toEvent(row: EventRow, origin: string) {
  return {
    id: row.id,
    eventId: row.legacy_event_id || row.id,
    ownerId: row.owner_id,
    organizerName: row.organizer_name,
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
    ticketLink: row.ticket_link,
    registrationInfo: row.registration_info,
    responsibilityLetterName: row.responsibility_letter_name,
    posterPath: row.poster_path,
    posterName: row.poster_name,
    posterContentType: row.poster_content_type,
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
    history: parseJson<Array<{ at: string; action: string; note?: string }>>(row.history_json, []),
    posterUrl: row.poster_path ? `${origin}/api/media?key=${encodeURIComponent(row.poster_path)}` : "",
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
    const verified = await jwtVerify(token, jwks, {
      issuer: env.OIDC_ISSUER,
      audience: env.OIDC_AUDIENCE,
    });
    const claims: JWTPayload = verified.payload;
    if (!claims.sub || typeof claims.email !== "string") return null;
    return {
      subject: claims.sub,
      issuer: String(claims.iss || env.OIDC_ISSUER),
      email: normalizeEmail(claims.email),
      name: typeof claims.name === "string" ? claims.name : "",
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
  if (emailList(env.EVENTARA_SUPERADMIN_EMAILS).includes(user.email)) return "superadmin";
  const admin = await env.DB.prepare(
    "SELECT active FROM admins WHERE email = ? LIMIT 1"
  ).bind(user.email).first<{ active: number }>();
  if (admin?.active) return "admin";
  if (emailList(env.EVENTARA_ADMIN_EMAILS).includes(user.email)) return "admin";
  return "organizer";
}

async function requireRole(user: AuthUser, env: Env, minimum: "admin" | "superadmin" = "admin") {
  const role = await roleFor(user, env);
  if (minimum === "superadmin" && role !== "superadmin") return failure("Akses khusus superadmin.", 403);
  if (role !== "admin" && role !== "superadmin") return failure("Akses khusus admin.", 403);
  return null;
}

async function allEvents(env: Env) {
  const result = await env.DB.prepare("SELECT * FROM events ORDER BY created_at DESC").all<EventRow>();
  return result.results || [];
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
  const result = await env.DB.prepare(
    `SELECT * FROM events WHERE owner_id IN (${marks}) OR legacy_owner_id IN (${marks}) ORDER BY created_at DESC`
  ).bind(...ids, ...ids).all<EventRow>();
  return result.results || [];
}

async function audit(env: Env, user: AuthUser, action: string, target = "", details = "") {
  const id = "aud_" + crypto.randomUUID().replace(/-/g, "");
  await env.DB.prepare(
    "INSERT INTO admin_audit (id, actor_user_id, actor_email, action, target, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, user.subject, user.email, action, target.slice(0, 180), details.slice(0, 500), now()).run();
}

async function handleMedia(request: Request, env: Env, user: AuthUser | null, origin: string) {
  const key = new URL(request.url).searchParams.get("key");
  if (!key || !key.startsWith("event-posters/")) return failure("Media tidak ditemukan.", 404);
  const event = await env.DB.prepare("SELECT * FROM events WHERE poster_path = ? LIMIT 1").bind(key).first<EventRow>();
  if (!event) return failure("Media tidak ditemukan.", 404);

  if (event.status !== "published") {
    if (!user) return failure("Akses media ditolak.", 401);
    const owners = await legacyOwnerIds(user, env);
    const isOwner = owners.includes(event.owner_id) || (!!event.legacy_owner_id && owners.includes(event.legacy_owner_id));
    const role = await roleFor(user, env);
    if (!isOwner && role !== "admin" && role !== "superadmin") return failure("Akses media ditolak.", 403);
  }

  const object = await env.MEDIA.get(key);
  if (!object) return failure("File tidak ditemukan di penyimpanan.", 404);
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  headers.set("Cache-Control", event.status === "published" ? "public, max-age=3600" : "private, no-store");
  return new Response(object.body, { headers });
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (method === "GET" && path === "/api/_healthcheck") {
    return response({ message: "Success", service: "eventara-budaya-api", storage: "cloudflare-d1-r2" });
  }

  const user = await authenticate(request, env);

  if (method === "GET" && path === "/api/media") {
    return handleMedia(request, env, user, url.origin);
  }

  if (method === "GET" && path === "/api/public/events") {
    const today = jakartaToday();
    const rows = (await allEvents(env)).filter(row =>
      row.status === "published" && (!row.end_date || row.end_date >= today)
    );
    return response({ events: rows.map(row => toEvent(row, url.origin)) });
  }

  if (method === "GET" && path === "/api/public/events/archive") {
    const today = jakartaToday();
    const rows = (await allEvents(env)).filter(row =>
      row.status === "cancelled" || (row.status === "published" && !!row.end_date && row.end_date < today)
    ).sort((a, b) => String(b.end_date || "").localeCompare(String(a.end_date || "")));
    return response({ events: rows.map(row => toEvent(row, url.origin)) });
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
    return response({ profile: toProfile(profile), events: events.map(row => toEvent(row, url.origin)) });
  }

  if (method === "GET" && path === "/api/access/me") {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    return response({ role: await roleFor(user, env) });
  }

  if (method === "GET" && path === "/api/organizer/me") {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const [profile, rows] = await Promise.all([allProfilesFor(user, env), eventsForOwner(user, env)]);
    return response({
      user: { userId: user.subject, email: user.email, name: user.name },
      role: await roleFor(user, env),
      profile: profile ? toProfile(profile) : null,
      events: rows.map(row => toEvent(row, url.origin)),
    });
  }

  if (method === "GET" && path === "/api/admin/events") {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const denied = await requireRole(user, env);
    if (denied) return denied;
    const rows = await allEvents(env);
    return response({ events: rows.map(row => toEvent(row, url.origin)) });
  }

  if (method === "GET" && path === "/api/admin/overview") {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const denied = await requireRole(user, env, "superadmin");
    if (denied) return denied;
    const [rows, adminRows] = await Promise.all([
      allEvents(env),
      env.DB.prepare("SELECT email, active FROM admins").all<{ email: string; active: number }>(),
    ]);
    return response({
      events: rows.length,
      pending: rows.filter(row => row.status === "pending").length,
      published: rows.filter(row => row.status === "published").length,
      revision: rows.filter(row => row.status === "revision").length,
      rejected: rows.filter(row => row.status === "rejected").length,
      admins: (adminRows.results || []).filter(row => row.active).length,
    });
  }

  if (method === "GET" && path === "/api/admin/users") {
    if (!user) return failure("Autentikasi diperlukan.", 401);
    const denied = await requireRole(user, env, "superadmin");
    if (denied) return denied;
    const result = await env.DB.prepare(
      "SELECT email, active, created_at, updated_at FROM admins WHERE active = 1 ORDER BY email"
    ).all<{ email: string; active: number; created_at: string; updated_at: string }>();
    return response({ admins: (result.results || []).map(row => ({
      email: row.email, active: Boolean(row.active), createdAt: row.created_at, updatedAt: row.updated_at,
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

  // Write routes will be added alongside the matching frontend auth adapter.
  // The production frontend is intentionally not pointed at this Worker yet.
  const writeRoutes = [
    "POST /api/organizer/profile",
    "POST /api/organizer/events",
    "PUT /api/organizer/events/:id",
    "POST /api/organizer/events/:id/cancel-request",
    "POST /api/admin/users",
    "POST /api/admin/events/:id/cancellation",
    "POST /api/admin/events/:id/review",
  ];
  if (writeRoutes.some(routeSpec => routeSpec.split(" ")[0] === method && path.startsWith(routeSpec.split(" ")[1].split("/:id")[0]))) {
    return failure("Endpoint ini belum diaktifkan pada tahap migrasi.", 501);
  }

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
