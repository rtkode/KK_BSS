import { Eye } from "lucide-react";
import { useT } from "@/i18n";
import { usePageAccess } from "./access";

/** Says so on every screen the person can open but not change: the account's module is set to
 *  view only, or their role only lets them look. The screens hide or switch off their edit
 *  controls, and the server refuses the changes anyway. */
export function ViewOnlyBanner() {
  const t = useT();
  const access = usePageAccess();
  if (access.level === "full") return null;
  return (
    <div role="status" data-testid="view-only" className="mb-5 flex items-center gap-3 rounded-2xl border border-sky-200/80 bg-sky-50 px-4 py-2.5 text-sm text-sky-900">
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-sky-100 text-sky-700"><Eye className="h-4 w-4" /></span>
      <span><b className="font-semibold">{t("viewOnly.title")}</b> {t(access.reason === "account" ? "viewOnly.account" : "viewOnly.role")}</span>
    </div>
  );
}
