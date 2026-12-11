import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, ArrowRight, Compass, MapPin, Pause, RotateCw } from "lucide-react";
import { Button, PlaceImage } from "../../components/primitives";
import "./DashboardHero.css";

const SCENES = [
  { name: "Spiti Valley", label: "Spiti Valley, Himachal Pradesh", caption: "Find your mountain moment", image: `${import.meta.env.BASE_URL}images/travel/spiti.jpg`, page: "https://commons.wikimedia.org/wiki/File:Spiti_River_Kaza_Himachal_Jun18_D72_7232.jpg", author: "Timothy A. Gonsalves" },
  { name: "Munnar", label: "Munnar, Kerala", caption: "A slower kind of escape", image: `${import.meta.env.BASE_URL}images/travel/munnar.jpg`, page: "https://commons.wikimedia.org/wiki/File:Munnar_Overview.jpg", author: "Kondephy" },
  { name: "Palolem Beach", label: "Palolem Beach, Goa", caption: "Let the coast call you", image: `${import.meta.env.BASE_URL}images/travel/palolem.jpg`, page: "https://commons.wikimedia.org/wiki/File:Palolem_Beach,_South_Goa.jpg", author: "iMahesh" },
];

export function DashboardHero({ onCreate }: { onCreate: () => void }) {
  const [scene, setScene] = useState(0);
  const [incoming, setIncoming] = useState<number | null>(null);
  const [reducedMotion] = useState(() => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);
  const [playing, setPlaying] = useState(!reducedMotion);
  const hero = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const cards = useRef<(HTMLButtonElement | null)[]>([]);
  const current = SCENES[scene]!;

  function choose(next: number) {
    if (next === scene || incoming !== null) return;
    if (reducedMotion || !hero.current?.animate) {
      setScene(next);
    } else {
      setIncoming(next);
    }
  }

  useEffect(() => {
    if (incoming === null || !layer.current || !hero.current) return;
    const from = cards.current[incoming]?.getBoundingClientRect();
    const to = hero.current.getBoundingClientRect();
    if (!from) return;
    let active = true;
    const animation = layer.current.animate([
      { left: `${from.left - to.left}px`, top: `${from.top - to.top}px`, width: `${from.width}px`, height: `${from.height}px`, borderRadius: "16px" },
      { left: "0px", top: "0px", width: `${to.width}px`, height: `${to.height}px`, borderRadius: "32px" },
    ], { duration: 680, easing: "cubic-bezier(.2,.75,.15,1)", fill: "forwards" });
    void animation.finished.then(() => {
      if (!active) return;
      setScene(incoming);
      setIncoming(null);
    }).catch(() => {});
    return () => { active = false; animation.cancel(); };
  }, [incoming]);

  useEffect(() => {
    if (!playing || incoming !== null) return;
    const timer = window.setInterval(() => choose((scene + 1) % SCENES.length), 4200);
    return () => window.clearInterval(timer);
  }, [playing, scene, incoming]);

  return (
    <>
      <div ref={hero} className="destination-hero">
        <div className="destination-hero__background"><PlaceImage key={current.image} src={current.image} alt={current.label} category="place" seed={current.name} eager className="size-full" /></div>
        {incoming !== null && <div ref={layer} className="destination-hero__expansion" aria-hidden="true"><img src={SCENES[incoming]!.image} alt="" /></div>}
        <span className="destination-hero__wordmark" aria-hidden="true">JOVI</span>
        <div className="destination-hero__top"><span><Compass aria-hidden="true" className="size-4" />A little wanderlust</span><div className="destination-hero__status"><span>0{scene + 1} <span className="opacity-50">/ 0{SCENES.length}</span></span>{!reducedMotion && <button type="button" onClick={() => setPlaying((value) => !value)} aria-label={playing ? "Pause automatic transitions" : "Resume automatic transitions"}>{playing ? <Pause aria-hidden="true" className="size-4" /> : <RotateCw aria-hidden="true" className="size-4" />}</button>}</div></div>
        <div className="destination-hero__copy"><p className="destination-hero__eyebrow">Good plans. Great company.</p><h1>Travel<br />beyond the<br /><em>group chat.</em></h1><p>Your people, a little wanderlust, and a plan that feels like all of you.</p><Button size="lg" onClick={onCreate}>Make a little escape <ArrowUpRight aria-hidden="true" className="size-4" /></Button></div>
        <figure className="destination-hero__feature" aria-label="Featured destination"><div className="destination-hero__feature-photo"><PlaceImage key={current.image} src={current.image} alt="" category="place" seed={current.name} eager className="size-full" /><span><MapPin aria-hidden="true" className="size-3.5" />{current.label}</span></div><figcaption><div><p>{current.name}</p><span>{current.caption}</span></div><button type="button" onClick={() => choose((scene + 1) % SCENES.length)} aria-label="Next destination"><ArrowRight aria-hidden="true" className="size-5" /></button></figcaption></figure>
        <aside className="destination-hero__note"><span className="destination-hero__note-icon"><Compass aria-hidden="true" className="size-5" /></span><p>Somewhere new.<br /><em>Your favourite people.</em></p><span>Your chat. Your choices.<br />One shared adventure.</span></aside>
        <div className="destination-hero__picker" role="group" aria-label="Destination inspiration">{SCENES.map((item, index) => <button key={item.name} ref={(element) => { cards.current[index] = element; }} type="button" aria-label={`Explore ${item.name}`} aria-pressed={index === scene} onClick={() => choose(index)}><PlaceImage src={item.image} alt="" category="place" seed={item.name} eager className="size-full" /><span>{item.name}</span></button>)}</div>
      </div>
      <details className="mt-2 text-right text-[11px] text-muted-strong"><summary className="cursor-pointer">Destination inspiration · Photo credits</summary><ul className="mt-2 space-y-1">{SCENES.map((item) => <li key={item.image}><a className="underline underline-offset-2" href={item.page} target="_blank" rel="noopener noreferrer">{item.name} — {item.author}</a> · <a className="underline underline-offset-2" href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer">CC BY-SA 4.0</a></li>)}</ul><p className="mt-1">Wikimedia Commons photos resized and cropped to fit. Photos retain the linked licence.</p></details>
    </>
  );
}
