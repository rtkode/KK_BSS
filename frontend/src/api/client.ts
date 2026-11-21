import createClient, { type Middleware } from "openapi-fetch";
import type { components, paths } from "./schema";

export type Schemas = components["schemas"];
export type Me = Schemas["Me"];
export type AuthState = Schemas["AuthState"];
export type Branding = Schemas["BrandingOut"];
export type Tenant = Schemas["TenantOut"];
export type TenantDetail = Schemas["TenantDetail"];
export type User = Schemas["UserOut"];
export type Role = Schemas["RoleOut"];
export type Credential = Schemas["CredentialOut"];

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
  invalid_code: "That code isn't right, or it has expired. Check it and try again.",
  email_unavailable: "Codes by email aren't available: no mail server is set up.",
  email_failed: "We couldn't send the email just now. Try again, or ask an admin to check the mail settings.",
  code_recently_sent: "A code was sent a moment ago. Wait a few seconds before asking for another.",
  uses_authenticator_app: "You sign in with an authenticator app, not a code by email.",
  mfa_already_enabled: "Two-factor sign-in is already set up.",
  current_password_incorrect: "Your current password is incorrect.",
  invalid_setup_token: "The setup token is wrong. You'll find it in the server log.",
  already_configured: "The database is already configured.",
  database_setup_failed: "The database was reachable but setting it up failed. Check the server log.",
  permission_denied: "You don't have permission to do that.",
  csrf_failed: "Your session changed in another tab. Reload the page and try again.",
  not_authenticated: "Please sign in.",
  setup_required: "The platform hasn't been set up yet.",
  account_suspended: "This account is suspended. Contact your provider.",
  not_found: "That item doesn't exist or isn't in your network.",
  own_account: "You can't change this for your own account. Ask the account above you.",
  user_outranks_you: "This user has permissions you don't have, so you can't change them.",
  role_outranks_you: "This role has permissions you don't have, so you can't change it.",
  cannot_change_own_access: "You can't change your own roles, status or two-factor settings.",
  use_change_password: "Use 'Change password' to change your own password.",
  system_role: "Built-in roles can't be changed.",
  maintenance_read_only: "The platform is read-only while data moves to a new database server. Try again shortly.",
  database_managed_by_environment: "The database is set in the server's environment, so it can't be changed here.",
  switch_in_progress: "A database move step is already running. Wait for it to finish.",
  test_connection_first: "Test the new server first.",
  copy_data_first: "Copy the data first.",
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
