import { useI18n } from ".";

/** Dotted server keys (e.g. "users.manage") become one path segment ("users_manage"). */
const seg = (key: string) => key.replace(/\./g, "_");
const pretty = (key: string) => key.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

/**
 * Names the server defines (modules, permissions, built-in roles, API scopes, account types),
 * translated when the language has them. Custom roles keep the name their author gave them.
 */
export function useCatalog() {
  const { tOr } = useI18n();
  return {
    module: (key: string, name: string) => tOr(`catalog.modules.${key}.name`, name),
    moduleText: (key: string, text: string) => tOr(`catalog.modules.${key}.description`, text),
    part: (key: string, name: string) => tOr(`catalog.parts.${seg(key)}.name`, name),
    partText: (key: string, text: string) => tOr(`catalog.parts.${seg(key)}.description`, text),
    /** A sub-module as the role editor groups rights. */
    section: (key: string, name: string) => tOr(`catalog.sections.${seg(key)}`, name),
    permission: (key: string, text: string) => tOr(`catalog.permissions.${seg(key)}`, text),
    scope: (key: string, text: string) => tOr(`catalog.scopes.${seg(key)}`, text),
    /** A role by key; `name`/`text` are the server's (custom roles fall through to them). */
    role: (key: string, name?: string) => tOr(`catalog.roles.${key}.name`, name ?? pretty(key)),
    roleText: (key: string, text: string | null | undefined) => tOr(`catalog.roles.${key}.description`, text ?? ""),
    tenantType: (type: string) => tOr(`catalog.tenantTypes.${type}`, pretty(type)),
  };
}
