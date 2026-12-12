import createClient, { type Middleware } from "openapi-fetch";
import { getLanguage, maybe, t, translateText } from "@/i18n/core";
import type { components, paths } from "./schema";
import { noteWrite } from "@/app/drafts/writes";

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

/** Successful saves mark unsaved work as saved (the minimised drafts tray, app/drafts). */
const saves: Middleware = {
  onResponse({ request, response }) {
    if (response.ok) noteWrite(request.method, request.url);
    return response;
  },
};

export const api = createClient<paths>({ baseUrl: "", credentials: "same-origin" });
api.use(csrf);
api.use(saves);

/** An API error with the server's detail code (e.g. "invalid_credentials"). */
export class ApiError extends Error {
  constructor(
    public status: number,
    public detail: unknown,
  ) {
    super(describe(detail));
  }
}


/** The server's detail in the reader's language: known codes (e.g. "invalid_credentials") come
 * from the "errors" texts, and English sentences the API writes from the "server" texts. */
function describe(detail: unknown): string {
  const lang = getLanguage();
  if (typeof detail === "string") return maybe(`errors.${detail}`) ?? translateText(lang, "server", detail);
  if (Array.isArray(detail)) {
    return detail
      .map((d) => translateText(lang, "server", typeof d === "string" ? d : (d as { msg?: string }).msg ?? t("errors.invalid_value")))
      .join(" ");
  }
  if (detail && typeof detail === "object" && typeof (detail as { code?: unknown }).code === "string") {
    return maybe(`errors.${(detail as { code: string }).code}`) ?? t("errors.generic");
  }
  return t("errors.generic");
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
