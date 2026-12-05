/**
 * Colour skin. index.html starts on "solana" (src/skin-solana.css). Opening any page with ?skin=brand brings back the
 * cream-and-brown brand colours, ?skin=solana goes back again, and the choice is remembered on this device.
 */
export const SKINS = ["solana", "brand"] as const;
export type Skin = (typeof SKINS)[number];

const KEY = "monktrader.skin";
const isSkin = (s: string | null | undefined): s is Skin => !!s && (SKINS as readonly string[]).includes(s);

export function applySkin(): Skin {
  const root = document.documentElement;
  let pick = new URLSearchParams(location.search).get("skin");
  try {
    if (isSkin(pick)) localStorage.setItem(KEY, pick);
    else pick = localStorage.getItem(KEY);
  } catch {
    // Storage blocked: the URL or the page's default still decides.
  }
  const skin: Skin = isSkin(pick) ? pick : isSkin(root.dataset.skin) ? root.dataset.skin : "solana";
  root.dataset.skin = skin;
  return skin;
}
