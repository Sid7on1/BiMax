import React, { useEffect, useRef, useState } from 'react';
import {
  Blocks, BookOpen, Braces, ChartNoAxesColumnIncreasing, CodeXml, Database, FileText, Globe2, Layers3,
  Monitor, Network, Package, Palette, Puzzle, ScanLine, Sparkles, SquareTerminal, Triangle, WandSparkles,
} from 'lucide-react';
import type { ExtensionKind } from '../../../shared/extension.market';

const serverGlyphs = [Network, Blocks, Database, Globe2, SquareTerminal, Puzzle];
const skillGlyphs = [Layers3, Sparkles, Package, BookOpen, WandSparkles, Braces];
const themes = [
  { match: /browser|web|crawl|search/, icon: Globe2, tone: 'cyan' },
  { match: /design|figma|ui-|style|composition/, icon: Palette, tone: 'violet' },
  { match: /react|code|typescript|refactor|debug|test/, icon: CodeXml, tone: 'blue' },
  { match: /deploy|terminal|shell|cli/, icon: SquareTerminal, tone: 'mint' },
  { match: /image|photo|video|media|screenshot/, icon: ScanLine, tone: 'rose' },
  { match: /data|sql|database|inventory/, icon: Database, tone: 'teal' },
  { match: /analytics|chart|report|metrics/, icon: ChartNoAxesColumnIncreasing, tone: 'amber' },
  { match: /document|pdf|writing|readme|docs/, icon: FileText, tone: 'amber' },
  { match: /desktop|screen|computer/, icon: Monitor, tone: 'blue' },
] as const;
const tones = ['cyan', 'violet', 'blue', 'mint', 'rose', 'teal', 'amber'];

function identityHash(value: string): number {
  let hash = 0;
  for (const char of value) hash = Math.imul(hash, 31) + char.charCodeAt(0) | 0;
  return hash >>> 0;
}

export function ExtensionIcon({ kind, name, publisher, project, iconId }: {
  kind: ExtensionKind;
  name: string;
  publisher?: string;
  project: string;
  iconId?: string;
}) {
  const element = useRef<HTMLSpanElement>(null);
  const [image, setImage] = useState<{ id: string; project: string; src: string }>();
  const market = window.bimax.extensionsMarket;
  useEffect(() => {
    const anchor = element.current;
    if (!anchor || !iconId || !market) return;
    let live = true;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void market.request<string>(project, { action: 'icon', id: iconId }).then(result => {
        if (live && result.ok && typeof result.value === 'string'
          && /^data:image\/(png|jpeg);base64,/.test(result.value)) setImage({ id: iconId, project, src: result.value });
      }).catch(() => {});
    }, { root: anchor.closest('.settings-page'), rootMargin: '120px 0px' });
    observer.observe(anchor);
    return () => { live = false; observer.disconnect(); };
  }, [iconId, market, project]);

  const seed = identityHash([kind, publisher, name].join(':'));
  const theme = themes.find(candidate => candidate.match.test(name.toLowerCase()));
  const glyphs = kind === 'mcp' ? serverGlyphs : skillGlyphs;
  const isVercel = publisher === 'vercel-labs' || publisher === 'com.vercel';
  const Glyph = isVercel ? Triangle : theme?.icon ?? glyphs[seed % glyphs.length];
  const tone = isVercel ? 'neutral' : theme?.tone ?? tones[seed % tones.length];
  const src = image?.id === iconId && image?.project === project ? image?.src : undefined;
  return <span ref={element} className="settings-extension-icon" data-tone={tone} data-image={src ? '' : undefined} aria-hidden="true">
    {src ? <img src={src} alt="" onError={() => setImage(undefined)} />
      : <Glyph size={20} strokeWidth={1.8} fill={isVercel ? 'currentColor' : undefined} />}
  </span>;
}
