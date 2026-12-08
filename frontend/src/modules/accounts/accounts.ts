import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, call, type Schemas } from "@/api/client";

export type TxMeta = Schemas["TxMeta"];
export type TxAccount = Schemas["TxAccount"];
export type TxCategory = Schemas["TxCategory"];
export type Tx = Schemas["TxOut"];
export type TxList = Schemas["TxList"];
export type TxIn = Schemas["TxIn"];
export type Kind = "expense" | "income";

export type TxFilters = {
  start: string;
  end: string;
  account?: string;
  kind?: Kind;
  category?: string;
  q?: string;
};

function query(f: TxFilters) {
  return {
    start: f.start,
    end: f.end,
    ...(f.account ? { account: f.account } : {}),
    ...(f.kind ? { kind: f.kind } : {}),
    ...(f.category ? { category: f.category } : {}),
    ...(f.q ? { q: f.q } : {}),
  };
}

export function csvUrl(f: TxFilters) {
  const qs = new URLSearchParams({ ...query(f), format: "csv" });
  return `/api/v1/accounts/transactions?${qs.toString()}`;
}

export function useTxMeta() {
  return useQuery({ queryKey: ["accounts", "meta"], queryFn: () => call(api.GET("/api/v1/accounts/meta")) });
}

export function useTransactions(f: TxFilters) {
  return useQuery({
    queryKey: ["accounts", "transactions", f],
    placeholderData: keepPreviousData,
    queryFn: () => call(api.GET("/api/v1/accounts/transactions", { params: { query: query(f) } })) as Promise<TxList>,
  });
}

/** Refresh the transactions, their categories and the reports they feed. */
export function useTxChanged() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ["accounts"] });
    void qc.invalidateQueries({ queryKey: ["reports"] });
  };
}
