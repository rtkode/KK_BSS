import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { ApiError } from "./api/client";
import { App } from "./app/App";
import { BrandingProvider } from "./app/BrandingProvider";
import { keys } from "./app/queries";
import { I18nProvider } from "./i18n";
import "./index.css";

// The server refused something for lack of a right: the person's access may have changed since
// the page loaded (say a module was set to view only), so fetch who they are again and the
// screens hide what they can no longer do.
const refused = (e: unknown) => {
  if (e instanceof ApiError && e.status === 403 && e.detail === "permission_denied") void queryClient.invalidateQueries({ queryKey: keys.me });
};
const queryClient: QueryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
  queryCache: new QueryCache({ onError: refused }),
  mutationCache: new MutationCache({ onError: refused }),
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <I18nProvider>
          <BrandingProvider>
            <App />
          </BrandingProvider>
        </I18nProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
