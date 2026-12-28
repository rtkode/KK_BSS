// The code samples of /APIs/Documentation, made from the entries in content/api.ts so that they can never drift apart.
import type { Call, Guide } from '../content/api.ts';

export const LANGS = ['cURL', 'JavaScript', 'Python'] as const;
export type Lang = (typeof LANGS)[number];
const SAMPLE: Record<string, string> = { plan_id: 'PLAN_ID', order_id: 'ORDER_ID', iccid: 'ICCID', id: 'ASSIGNED_ID' };

export function snippet(g: Guide, c: Call, lang: Lang): string {
  const url = g.base + c.path.replace(/\{(\w+)\}/g, (_, k) => SAMPLE[k]) + (c.query ? `?${c.query}` : '');
  const heads: [string, string][] = [g.id === 'B2B' ? ['Authorization', 'Bearer YOUR_KEY'] : ['X-Api-Key', 'YOUR_KEY']];
  const json = c.body;
  if (lang === 'cURL') return [
    `curl ${c.method === 'GET' ? '' : `-X ${c.method} `}"${url}"`, ...heads.map(([k, v]) => `-H "${k}: ${v}"`),
    ...(json ? ['-H "Content-Type: application/json"', `-d '${JSON.stringify(c.body, null, 2)}'`] : []),
  ].join(' \\\n  ');
  if (lang === 'JavaScript') {
    const all = [...heads, ...(json ? [['Content-Type', 'application/json']] : [])], inside = [
      c.method !== 'GET' && `method: '${c.method}',`, `headers: {\n${all.map(([k, v]) => `    '${k}': '${v}',`).join('\n')}\n  },`,
      json && `body: JSON.stringify(${JSON.stringify(c.body, null, 2).replace(/"(\w+)":/g, '$1:').replace(/\n/g, '\n  ')}),`,
    ].filter(Boolean);
    return `const answer = await fetch('${url}', {\n  ${inside.join('\n  ')}\n});\nconst data = await answer.json();`;
  }
  const py = (v: unknown) => JSON.stringify(v, null, 4).replace(/\b(true|false|null)\b(?=,?$)/gm, x => ({ true: 'True', false: 'False', null: 'None' })[x]!).replace(/\n/g, '\n    ');
  return `import requests\n\nanswer = requests.${c.method.toLowerCase()}(\n    "${url}",\n    headers={${heads.map(([k, v]) => `"${k}": "${v}"`).join(', ')}},\n${c.body ? `    json=${py(c.body)},\n` : ''}    timeout=30,\n)\ndata = answer.json()`;
}
