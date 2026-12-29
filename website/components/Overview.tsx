'use client';
import { useRef, useState } from 'react';
import { did } from '@/lib/watch';
import { file } from '@/lib/links';

/** The product in one film, on a screen of its own. Nothing of it is loaded before somebody asks for it. Afterwards the visitor can talk to us or see it again. */
export function Overview() {
  const box = useRef<HTMLDialogElement>(null), film = useRef<HTMLVideoElement>(null), [on, setOn] = useState(false), [over, setOver] = useState(false);
  const play = () => { did('film'); setOn(true); setOver(false); box.current?.showModal(); requestAnimationFrame(() => { const v = film.current; if (v) { v.currentTime = 0; v.play().catch(() => {}); } }); };
  const close = () => { film.current?.pause(); setOn(false); };
  return <>
    <button className="watch" aria-label="Take a walkthrough" onClick={play} aria-haspopup="dialog"><i aria-hidden="true" /><span><em>Take a</em> <strong>walkthrough</strong></span></button>
    <dialog ref={box} className="cinema" aria-label="telko.lab in one film" onClose={close}>
      {on && <video ref={film} src={file('media/overview.mp4')} poster={file('media/overview.webp')} controls={!over} playsInline preload="auto" onPlay={() => setOver(false)} onEnded={() => setOver(true)}>
        <track kind="captions" srcLang="en" label="English" src={file('media/overview.vtt')} />
      </video>}
      {over && <div className="cinema-end"><a className="btn" href="#start" onClick={() => box.current?.close()}>Talk to us</a><button className="btn line" onClick={() => film.current?.play()}>Watch again</button></div>}
      <button className="cinema-x" aria-label="Close the walkthrough" onClick={() => box.current?.close()}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg></button>
    </dialog>
  </>;
}
