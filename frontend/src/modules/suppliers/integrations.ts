import { useQuery } from "@tanstack/react-query";
import { api, call, type Schemas } from "@/api/client";

export type Adapter = Schemas["AdapterOut"];
export type Operation = Schemas["OperationOut"];
export type Param = Schemas["ParamOut"];

/** The supplier integrations the server knows (Roamability, sFTP...), with their settings and operations. */
export function useAdapters() {
  return useQuery({
    queryKey: ["supplier-api", "adapters"],
    queryFn: () => call(api.GET("/api/v1/supplier-api/adapters")),
    staleTime: 10 * 60_000,
  });
}
