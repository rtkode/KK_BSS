'use client';
import { useEffect, useState, type CSSProperties } from 'react';
import { Bars } from '../Bits';

const TEAM: [string, string, string][] = [['San Francisco', 'America/Los_Angeles', 'Noah'], ['New York', 'America/New_York', 'Ines'], ['Lisbon', 'Europe/Lisbon', 'Maya'], ['Dubai', 'Asia/Dubai', 'Omar'], ['Singapore', 'Asia/Singapore', 'Wei'], ['Tokyo', 'Asia/Tokyo', 'Yuki']];
const SKY: [number, string, string][] = [[0, '#0A1433', '#18265A'], [5, '#1A2560', '#59508F'], [7, '#5E7FC4', '#FFC79B'], [9, '#3E8FDB', '#BFE2F7'], [16, '#3B86D1', '#D5E9F4'], [18, '#4A5FA8', '#FF9E6B'], [20, '#1B2353', '#5A417E'], [22, '#0A1433', '#18265A']];
const doing = (h: number) => h < 6 || h >= 23 ? 'Asleep' : h < 9 ? 'On the way in' : h < 12 ? 'With a client' : h < 14 ? 'At lunch' : h < 18 ? 'In a meeting' : h < 20 ? 'On the way home' : 'Calling home';

/** One company, awake somewhere at every hour. The clocks and the skies are the real ones; the people are an example. */
export function Zones({ brand }: { brand: string }) {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => { setNow(new Date()); const id = setInterval(() => setNow(new Date()), 10000); return () => clearInterval(id); }, []);
  return <div className="zones">{TEAM.map(([city, tz, who], i) => {
    const time = now ? new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(now) : '09:41', h = +time.slice(0, 2), sky = SKY.filter(s => s[0] <= h).pop()!, pale = h >= 7 && h < 18;
    return <article key={city} className={pale ? 'day' : ''} style={{ '--a': sky[1], '--b': sky[2], '--i': i } as CSSProperties}><strong>{city}</strong><time>{time}</time><p><b>{who}</b>{doing(h)}</p></article>;
  })}<p className="wire"><Bars /><b>{brand}</b></p></div>;
}
