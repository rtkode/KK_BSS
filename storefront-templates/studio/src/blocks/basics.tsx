/** Basics: hero, heading, text, picture, picture and text, video, buttons, space. */
import { imageUrl } from "../data";
import { Icon } from "../icons";
import { tr } from "../i18n";
import { Markdown, safeHref } from "../md";
import { inBuilder } from "../builder";
import { Txt } from "../Section";
import { prop, str, type Block } from "../spec";
import { Btn, Head, Placeholder } from "./common";
import { Finder } from "./shop";

const ratio = (r: string) => (r && r !== "auto" ? { aspectRatio: r.replace(":", " / ") } : undefined);

export function Hero({ b }: { b: Block }) {
  const media = str(b, "media");
  const pic = imageUrl(prop(b, "image"));
  const ticks = prop<{ text?: string }[]>(b, "ticks") ?? [];
  const side = media === "left" || media === "right";
  return (
    <div className={`hero h-${str(b, "height")} m-${media}${side && (pic || inBuilder) ? " has-side" : ""}`}>
      {media === "behind" && pic && <img className="hero-bg" src={pic} alt="" />}
      <div className="hero-copy">
        <Txt k="eyebrow" as="p" className="eyebrow" />
        <Txt k="title" as="h1" className="hero-title" />
        <Txt k="subtitle" as="p" className="lead" />
        {ticks.length > 0 && <ul className="ticks">{ticks.filter((t) => t.text).map((t, i) => <li key={i}><Icon name="check" size={16} />{t.text}</li>)}</ul>}
        <div className="row">
          <Btn label={str(b, "button_label")} url={str(b, "button_url")} k="button_label" />
          <Btn label={str(b, "button2_label")} url={str(b, "button2_url")} look="second" k="button2_label" />
        </div>
        {prop<boolean>(b, "show_search") && <Finder compact />}
      </div>
      {side && (pic ? <img className="hero-pic" src={pic} alt="" /> : inBuilder ? <div className="hero-pic ph"><Placeholder>{tr("Add a picture.")}</Placeholder></div> : null)}
    </div>
  );
}

export function Heading({ b }: { b: Block }) {
  return <Head eyebrow={str(b, "eyebrow")} title={str(b, "title")} subtitle={str(b, "subtitle")} size={str(b, "size")} />;
}

export function Text({ b }: { b: Block }) {
  return (
    <div className="prose-wrap">
      <Txt k="title" as="h2" className="title" />
      <div className={`prose cols-${str(b, "columns")}`}><Markdown text={str(b, "body")} /></div>
    </div>
  );
}

export function Picture({ b }: { b: Block }) {
  const pic = imageUrl(prop(b, "image"));
  const link = safeHref(str(b, "link"));
  const img = pic
    ? <img src={pic} alt={str(b, "alt")} className={prop<boolean>(b, "rounded") ? "pic round" : "pic"} style={ratio(str(b, "ratio"))} loading="lazy" />
    : inBuilder ? <div className="pic ph" style={ratio(str(b, "ratio") || "16:9")}><Placeholder>{tr("Add a picture.")}</Placeholder></div> : null;
  if (!img) return null;
  return (
    <figure className="figure">
      {link ? <a href={link}>{img}</a> : img}
      <Txt k="caption" as="figcaption" />
    </figure>
  );
}

export function ImageText({ b }: { b: Block }) {
  const pic = imageUrl(prop(b, "image"));
  return (
    <div className={`split side-${str(b, "side")}`}>
      <div className="split-media">
        {pic ? <img className="pic round" src={pic} alt="" style={ratio(str(b, "ratio"))} loading="lazy" />
          : <div className="pic ph round" style={ratio(str(b, "ratio"))}>{inBuilder ? <Placeholder>{tr("Add a picture.")}</Placeholder> : <Icon name="plane" size={64} />}</div>}
      </div>
      <div className="split-copy">
        <Txt k="eyebrow" as="p" className="eyebrow" />
        <Txt k="title" as="h2" className="title" />
        <div className="prose"><Markdown text={str(b, "body")} /></div>
        <div className="row"><Btn label={str(b, "button_label")} url={str(b, "button_url")} k="button_label" /></div>
      </div>
    </div>
  );
}

/** YouTube, Vimeo, or a video file. */
function embed(url: string): { kind: "frame" | "file"; src: string } | null {
  const yt = /(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{6,})/.exec(url);
  if (yt) return { kind: "frame", src: `https://www.youtube-nocookie.com/embed/${yt[1]}` };
  const vimeo = /vimeo\.com\/(\d+)/.exec(url);
  if (vimeo) return { kind: "frame", src: `https://player.vimeo.com/video/${vimeo[1]}` };
  if (/^https:\/\/\S+\.(mp4|webm)(\?\S*)?$/i.test(url)) return { kind: "file", src: url };
  return null;
}

export function Video({ b }: { b: Block }) {
  const v = embed(str(b, "url"));
  const box = { aspectRatio: (str(b, "ratio") || "16:9").replace(":", " / ") };
  return (
    <div className="video-wrap">
      <Txt k="title" as="h2" className="title" />
      {!v ? (inBuilder ? <div className="video ph" style={box}><Placeholder>{tr("Add a video link.")}</Placeholder></div> : null)
        : v.kind === "file" ? <video className="video" style={box} src={v.src} controls playsInline preload="metadata" />
        : inBuilder ? <div className="video ph" style={box}><Icon name="play" size={56} /></div>
        : <iframe className="video" style={box} src={v.src} title={str(b, "title") || "Video"} loading="lazy"
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen />}
    </div>
  );
}

export function Buttons({ b }: { b: Block }) {
  const items = prop<{ label?: string; url?: string; look?: string }[]>(b, "items") ?? [];
  return <div className="row buttons">{items.map((x, i) => <Btn key={i} label={x.label ?? ""} url={x.url} look={x.look} />)}</div>;
}

export function Spacer({ b }: { b: Block }) {
  const line = str(b, "line");
  return <div className={`spacer line-${line}`} style={{ height: Number(prop(b, "size")) || 48 }} />;
}
