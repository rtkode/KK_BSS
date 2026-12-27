// The signs and patterns of the eight brand designs in lib/design.ts. Type and layout are in app/looks.css.

/** The brand's own sign. */
export function Mark({ id, letter }: { id: string; letter: string }) {
  const t = (y: number, size: number, fill = 'var(--on)') => <text x="24" y={y} textAnchor="middle" fontSize={size} fill={fill} className="lk-type">{letter}</text>;
  return <svg className="lk-mark" viewBox="0 0 48 48" aria-hidden="true">{{
    stadium: <><path d="M4 3h40v24c0 9-9 15-20 19C13 42 4 36 4 27Z" fill="var(--c)" /><path d="M4 3h40v7H4Z" fill="#fff" opacity=".9" />{t(34, 24)}</>,
    maison: <><circle cx="24" cy="24" r="22.5" fill="none" stroke="var(--gold)" /><circle cx="24" cy="24" r="19" fill="none" stroke="var(--gold)" strokeWidth=".5" />{t(32, 25, 'var(--gold)')}</>,
    pop: <><path d="M24 2c5 0 6 4 10 5s8 1 10 6-1 8 0 12-1 9-5 12-8 3-12 5-9 5-13 1-7-3-10-8-1-8-1-13S1 13 5 9s7-2 11-4 4-3 8-3Z" fill="var(--c)" /><circle cx="17" cy="19" r="3" fill="var(--on)" /><circle cx="31" cy="19" r="3" fill="var(--on)" /><path d="M14 27c4 8 16 8 20 0" fill="none" stroke="var(--on)" strokeWidth="3.4" strokeLinecap="round" /></>,
    arcade: <><path d="M14 3h31v31L34 45H3V14Z" fill="none" stroke="var(--lit)" strokeWidth="2.5" />{t(33, 26, 'var(--lit)')}</>,
    press: <><rect width="48" height="48" fill="var(--c)" />{t(38, 40)}</>,
    studio: <><path d="M0 0h24v24H0Z" fill="var(--c)" /><path d="M24 24V0a24 24 0 0 1 24 24ZM24 24h24v24a24 24 0 0 1-24-24Z" fill="currentColor" /><circle cx="12" cy="36" r="12" fill="currentColor" /></>,
    wander: <><circle cx="24" cy="24" r="23" fill="#FFB36B" /><path d="M1 27c8-6 15-6 23 0s15 6 23 0A23 23 0 0 1 1 27Z" fill="var(--c)" /><circle cx="24" cy="16" r="6" fill="#fff" /></>,
    record: <><circle cx="24" cy="24" r="23" fill="#0B0B0B" /><circle cx="24" cy="24" r="16" fill="none" stroke="#fff" opacity=".35" /><circle cx="24" cy="24" r="9" fill="var(--c)" /><circle cx="24" cy="24" r="2" fill="#0B0B0B" /></>,
  }[id]}</svg>;
}

const n = (count: number) => Array.from({ length: count }, (_, i) => i);
/** The pattern behind a SIM card and on top of a shop. */
export function Art({ id }: { id: string }) {
  return <svg className="lk-art" viewBox="0 0 320 200" preserveAspectRatio="xMaxYMid slice" aria-hidden="true">{{
    stadium: <><path d="M196 200 276 0h30l-80 200ZM246 200 326 0h16l-80 200ZM150 200 230 0h20l-80 200Z" fill="var(--lit)" /><path d="M282 200 362 0h8l-80 200Z" fill="#fff" /></>,
    maison: <g fill="none" stroke="var(--gold)" strokeWidth=".8">{n(5).flatMap(r => n(7).flatMap(c => [30, 22, 14, 6].map(k => <path key={`${r}${c}${k}`} opacity={.2 + r * .1} d={`M${150 + c * 60 - (r % 2) * 30 - k} ${50 + r * 40}a${k} ${k} 0 0 1 ${k * 2} 0`} />)))}</g>,
    pop: <><circle cx="284" cy="40" r="62" fill="#FFD43B" /><path d="M150 214c0-40 30-62 62-62s46 26 82 20 44 20 44 60Z" fill="#fff" opacity=".9" /><path className="squiggle" d="M206 180q9-16 18 0t18 0 18 0" fill="none" stroke="#1D1B3A" strokeWidth="6" strokeLinecap="round" /><circle cx="236" cy="112" r="15" fill="#3BC9DB" /></>,
    arcade: <><circle cx="250" cy="98" r="58" fill="var(--lit)" opacity=".16" /><circle cx="250" cy="98" r="36" fill="var(--lit)" opacity=".22" /><g stroke="var(--lit)" fill="none" strokeWidth="1">{n(15).map(i => <path key={i} opacity=".55" d={`M250 108 ${-170 + i * 60} 200`} />)}{[112, 120, 132, 150, 174].map(y => <path key={y} opacity=".55" d={`M0 ${y}H320`} />)}</g><path d="M0 0H320V108H0Z" fill="var(--night)" opacity=".55" /><path d="M222 108v-22h12V64h14V44h12v28h14v18h12v18Z" fill="var(--lit)" /></>,
    press: <g fill="var(--c)">{n(13).flatMap(r => n(14).map(c => { const x = 150 + c * 13.5 + (r % 2) * 6.75, y = r * 16 + 4, s = 6.6 - Math.hypot(x - 268, y - 92) / 15; return s > .5 ? <circle key={`${r}.${c}`} cx={x.toFixed(1)} cy={y} r={s.toFixed(1)} /> : null; }))}</g>,
    studio: <><path d="M220 0h100v100a100 100 0 0 1-100-100Z" fill="currentColor" /><circle cx="270" cy="150" r="50" fill="currentColor" opacity=".9" /><path d="M170 100h50v50a50 50 0 0 1-50-50Z" fill="#fff" /></>,
    wander: <><path d="M0 0h320v200H0Z" fill="url(#lk-sky)" /><defs><linearGradient id="lk-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--dark)" /><stop offset="1" stopColor="#FFB36B" /></linearGradient></defs><circle cx="244" cy="92" r="36" fill="#FFE3B8" /><path d="M0 142c60-34 104-22 160 0s110 10 160-18v76H0Z" fill="var(--c)" opacity=".5" /><path d="M0 170c70-30 130-8 190 0s90-6 130-22v52H0Z" fill="var(--deep)" /></>,
    record: <><g fill="none" stroke="var(--ring,#fff)">{n(9).map(i => <circle key={i} cx="262" cy="100" r={34 + i * 11} opacity={.55 - i * .045} strokeWidth="1.6" />)}</g><circle cx="262" cy="100" r="25" fill="var(--disc,var(--c))" /><circle cx="262" cy="100" r="4" fill="#0B0B0B" /></>,
  }[id]}</svg>;
}
