import { Color } from 'three';
import type { StudioConfig } from './types';

/** Extend the selected canvas backdrop across the workspace. The device canvas
 * itself stays transparent, so its export aspect never creates a visible card. */
export function studioBackdrop(config: Pick<StudioConfig, 'background' | 'backgroundStyle'>) {
  const base = new Color(config.background);
  const top = base.clone().lerp(new Color('#ffffff'), 0.28);
  const bottom = base.clone().lerp(new Color('#767087'), 0.1);
  const background =
    config.backgroundStyle === 'gradient'
      ? `linear-gradient(180deg,#${top.getHexString()} 0%,${config.background} 57%,#${bottom.getHexString()} 100%)`
      : config.background;
  const luminance = (color: Color) => 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
  const label = (color: Color) => {
    // The CSS gradient uses rounded hex stops, as does the canvas backdrop.
    const light = luminance(new Color('#' + color.getHexString()));
    const muted =
      light > 0.55 ? '#555650' : light > 0.18 ? '#171717' : light < 0.06 ? '#aaa9a2' : '#f4f2ee';
    const ink = luminance(new Color(muted));
    const contrast = (Math.max(light, ink) + 0.05) / (Math.min(light, ink) + 0.05);
    // Preserve the quiet palette when readable; custom midtones may need a
    // stronger foreground to retain small-text contrast.
    if (contrast >= 4.5) return muted;
    return (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? '#000000' : '#ffffff';
  };
  return {
    background,
    caption: label(config.backgroundStyle === 'gradient' ? top : base),
    content: label(base),
    hint: label(config.backgroundStyle === 'gradient' ? bottom : base),
  };
}
