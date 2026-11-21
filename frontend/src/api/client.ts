import createClient, { type Middleware } from "openapi-fetch";
import type { components, paths } from "./schema";

export type Schemas = components["schemas"];
export type Me = Schemas["Me"];
export type AuthState = Schemas["AuthState"];
export type Branding = Schemas["BrandingOut"];

/** CSRF token for the current session. Sent on every write; refreshed after each auth step. */
let csrfToken: string | null = null;
export const setCsrfToken = (token: string | null) => {
  csrfToken = token;
};

const csrf: Middleware = {
  onRequest({ request }) {
    if (csrfToken && !["GET", "HEAD", "OPTIONS"].includes(request.method)) {
      request.headers.set("X-CSRF-Token", csrfToken);
    }
    return request;
  },
};

export const api = createClient<paths>({ baseUrl: "", credentials: "same-origin" });
api.use(csrf);

/** An API error with the server's detail code (e.g. "invalid_credentials"). */
export class ApiError extends Error {
  constructor(
    public status: number,
    public detail: unknown,
  ) {
    super(describe(detail));
  }
}

const MESSAGES: Record<string, string> = {
  invalid_credentials: "That email and password don't match.",
  account_locked: "Too many failed attempts. The account is locked for a few minutes.",
  too_many_attempts: "Too many attempts. Wait a minute and try again.",
  invalid_code: "That code isn't right. Check your authenticator app and try again.",
  current_password_incorrect: "Your current password is incorrect.",
  invalid_setup_token: "The setup token is wrong. You'll find it in the server log.",
  already_configured: "The database is already configured.",
  database_setup_failed: "The database was reachable but setting it up failed. Check the server log.",
  permission_denied: "You don't have permission to do that.",
  csrf_failed: "Your session changed in another tab. Reload the page and try again.",
  not_authenticated: "Please sign in.",
  setup_required: "The platform hasn't been set up yet.",
};

function describe(detail: unknown): string {
  if (typeof detail === "string") return MESSAGES[detail] ?? detail;
  if (Array.isArray(detail)) {
    return detail
      .map((d) => (typeof d === "string" ? d : (d as { msg?: string }).msg ?? "Invalid value"))
      .join(" ");
  }
  return "Something went wrong. Please try again.";
}

/** Unwrap an openapi-fetch result: return data or throw ApiError. */
export async function call<T>(
  promise: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  const { data, error, response } = await promise;
  if (!response.ok) {
    const detail = (error as { detail?: unknown } | undefined)?.detail ?? response.statusText;
    throw new ApiError(response.status, detail);
  }
  return data as T;
}
