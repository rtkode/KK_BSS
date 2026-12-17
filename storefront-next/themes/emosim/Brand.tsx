import { apiUrl, live, store } from "./store";

/**
 * The shop's logo. In a real shop it is the partner's own logo (or its name when it has none);
 * the demo shows the EMOSIM artwork the design was drawn with.
 */
export function ShopLogo({ variant = "header" }: { variant?: "header" | "footer" | "plans" }) {
  if (!live) {
    if (variant === "plans") return <img src="assets/3158a.png" alt={store.name} />;
    return (
      <div className={`logo-crop ${variant === "footer" ? "logo-crop--footer" : ""}`}>
        <img src={`assets/${variant === "footer" ? "3158a.png" : "75c91.png"}`} alt={store.name} />
      </div>
    );
  }
  const src = apiUrl(store.logo_url);
  return (
    <span className={`shop-logo shop-logo--${variant}`}>
      {src ? <img src={src} alt={store.name} /> : <b>{store.name}</b>}
    </span>
  );
}
