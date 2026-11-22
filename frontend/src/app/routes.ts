/** Screens built into the app, offered as route paths in Settings > Menu. */
export const KNOWN_ROUTES: { path: string; label: string }[] = [
  { path: "/", label: "Dashboard" },
  { path: "/network", label: "Partner network" },
  { path: "/users", label: "Users" },
  { path: "/roles", label: "Roles" },
  { path: "/master-data/countries", label: "Countries" },
  { path: "/master-data/regions", label: "Regions" },
  { path: "/suppliers", label: "Suppliers" },
  { path: "/api-keys", label: "API access" },
  { path: "/audit", label: "Audit log" },
  { path: "/settings", label: "All settings" },
  { path: "/settings/appearance", label: "Appearance" },
  { path: "/settings/branding", label: "Branding" },
  { path: "/settings/mail", label: "Email" },
  { path: "/settings/security", label: "Security" },
  { path: "/settings/database", label: "Database server" },
  { path: "/settings/menu", label: "Menu" },
];
