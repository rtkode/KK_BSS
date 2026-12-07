/** Sample data for the demo (the template opened without a shop). */
import type { Destination, Plan } from "./shop";

const rows: [string, string, string, number, boolean][] = [
  ["US", "United States", "North America", 4.5, true], ["GB", "United Kingdom", "Europe", 3.9, true],
  ["FR", "France", "Europe", 3.9, true], ["ES", "Spain", "Europe", 3.9, true], ["IT", "Italy", "Europe", 3.9, true],
  ["DE", "Germany", "Europe", 3.9, false], ["PT", "Portugal", "Europe", 3.9, false], ["GR", "Greece", "Europe", 4.2, false],
  ["TR", "Turkey", "Asia", 5.5, true], ["AE", "United Arab Emirates", "Asia", 7.9, true], ["JP", "Japan", "Asia", 5.9, true],
  ["TH", "Thailand", "Asia", 4.9, true], ["SG", "Singapore", "Asia", 5.2, false], ["IN", "India", "Asia", 4.5, false],
  ["ID", "Indonesia", "Asia", 4.9, false], ["AU", "Australia", "Oceania", 6.5, false], ["CA", "Canada", "North America", 6.9, false],
  ["MX", "Mexico", "North America", 5.9, false], ["BR", "Brazil", "South America", 6.5, false], ["ZA", "South Africa", "Africa", 6.9, false],
  ["EG", "Egypt", "Africa", 5.9, false], ["NG", "Nigeria", "Africa", 7.5, false], ["KE", "Kenya", "Africa", 6.9, false], ["MA", "Morocco", "Africa", 5.5, false],
];

export const DEMO_COUNTRIES: Destination[] = rows.map(([code, name, continent, from, popular]) => ({
  code, name, continent, popular, plans: 5, from_price: from, currency: "USD",
}));

export async function demoPlans(code: string): Promise<Plan[]> {
  const base = DEMO_COUNTRIES.find((d) => d.code === code)?.from_price ?? 4.5;
  const sizes: [number, number, number, boolean][] = [[1, 7, 1, false], [3, 15, 2.2, false], [5, 30, 3.2, false], [10, 30, 5, false], [20, 30, 8, true]];
  const own = sizes.map(([gb, days, mult, full]) => ({
    id: `${code}-${gb}`, name: `${gb} GB`, catalogue_name: "", kind: "single" as const, service: (full ? "full" : "data") as Plan["service"],
    data: `${gb} GB`, data_amount: gb, data_unit: "GB", validity_days: days, voice_minutes: full ? 100 : null, sms_count: full ? 50 : null,
    price: Math.round(base * mult * 100) / 100, currency: "USD", countries: 1, popular: gb === 5,
    token_price: Math.ceil(base * mult - 1e-9),
  }));
  return [...own, { ...own[2], id: `${code}-global`, name: "5 GB", catalogue_name: "Global 120", kind: "global", countries: 120, price: 29, token_price: 29, popular: false }];
}
