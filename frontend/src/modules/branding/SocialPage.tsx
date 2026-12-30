import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { api, call, type Schemas } from "@/api/client";
import { stateCard, StatePill } from "@/app/CardState";
import { PageHeader } from "@/app/AdminLayout";
import { useCan } from "@/app/access";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Alert, Button, Field, Spinner, cx } from "@/ui";

type Links = Schemas["SocialLinks"];
type Network = keyof Links;

/** `open`: where a new page is made on that site. */
const NETWORKS: { key: Network; name: string; colour: string; letter: string; example: string; open: string }[] = [
  { key: "instagram", name: "Instagram", colour: "#C13584", letter: "I", example: "instagram.com/yourbrand", open: "https://www.instagram.com/accounts/emailsignup/" },
  { key: "facebook", name: "Facebook", colour: "#1877F2", letter: "f", example: "facebook.com/yourbrand", open: "https://www.facebook.com/pages/create" },
  { key: "linkedin", name: "LinkedIn", colour: "#0A66C2", letter: "in", example: "linkedin.com/company/yourbrand", open: "https://www.linkedin.com/company/setup/new/" },
  { key: "youtube", name: "YouTube", colour: "#CC0000", letter: "Y", example: "youtube.com/@yourbrand", open: "https://www.youtube.com/create_channel" },
];
const KEY = ["branding", "social"];
const short = (url: string) => url.replace(/^https:\/\/(www\.)?/, "");
const toForm = (l: Links) => Object.fromEntries(NETWORKS.map((n) => [n.key, l[n.key] ? short(l[n.key]!) : ""])) as Record<Network, string>;

/** Settings > Social accounts: the account's own pages, saved once and used in campaign emails
 *  and, for the platform, on the telko.lab website. */
export function SocialPage() {
  const t = useT();
  const qc = useQueryClient();
  const { data: me } = useMe();
  const canEdit = useCan("branding.manage");
  const saved = useQuery({ queryKey: KEY, queryFn: () => call(api.GET("/api/v1/branding/social")) });
  const [form, setForm] = useState<Record<Network, string> | null>(null);
  useEffect(() => {
    if (saved.data && !form) setForm(toForm(saved.data));
  }, [saved.data, form]);
  const save = useMutation({
    mutationFn: (body: Links) => call(api.PUT("/api/v1/branding/social", { body })),
    onSuccess: (l) => { qc.setQueryData(KEY, l); setForm(toForm(l)); },
  });

  if (saved.error) return <Alert>{saved.error.message}</Alert>;
  if (!saved.data || !form) return <Spinner />;
  const links = saved.data;
  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate(form); };

  return (
    <>
      <PageHeader title={t("social.title")} subtitle={t(me?.tenant_type === "platform" ? "social.subtitlePlatform" : "social.subtitle")} />
      <form onSubmit={submit} className="space-y-4">
        <div className="grid gap-4 md:grid-cols-2" data-tour="social-cards">
          {NETWORKS.map((n) => {
            const url = links[n.key];
            return (
              <section key={n.key} aria-label={n.name} className={cx("rounded-xl p-4", stateCard(url ? "live" : "off"))}>
                <div className="mb-3 flex items-center gap-3">
                  <span aria-hidden="true" className="sc-dim grid size-9 shrink-0 place-items-center rounded-lg text-sm font-bold text-white" style={{ background: n.colour }}>{n.letter}</span>
                  <h2 className="flex-1 font-semibold text-slate-900">{n.name}</h2>
                  <StatePill state={url ? "live" : "off"}>{t(url ? "social.linked" : "social.notLinked")}</StatePill>
                </div>
                <Field label={t("social.address")} name={n.key} maxLength={300} disabled={!canEdit} autoComplete="off" placeholder={n.example}
                  value={form[n.key]} onChange={(e) => setForm({ ...form, [n.key]: e.target.value })} />
                <a href={url ?? n.open} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-brand hover:underline">
                  {url ? t("social.view") : t("social.create", { network: n.name })}<ExternalLink className="size-3.5" />
                </a>
              </section>
            );
          })}
        </div>
        {save.error && <Alert>{save.error.message}</Alert>}
        {save.isSuccess && <Alert tone="success">{t("social.saved")}</Alert>}
        {canEdit && <Button type="submit" busy={save.isPending}>{t("common.save")}</Button>}
      </form>
    </>
  );
}
