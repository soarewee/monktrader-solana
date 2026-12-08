() => {
  // Collect every visible text character on the slide with its box, baseline and style.
  const slide = document.querySelector('.slide') || document.body;
  const sr = slide.getBoundingClientRect();
  const owners = [], ownerIdx = new Map();
  const styles = [], styleIdx = new Map();
  const ascCache = new Map();
  const probeHost = document.createElement('div');
  probeHost.style.cssText = 'position:absolute;left:0;top:0;white-space:nowrap;visibility:hidden;pointer-events:none';
  document.body.appendChild(probeHost);

  const ownerOf = (el) => {
    let e = el;
    while (e && e !== slide) {
      const d = getComputedStyle(e).display;
      if (d !== 'inline' && d !== 'contents') return e;
      e = e.parentElement;
    }
    return slide;
  };
  const opacityOf = (el) => {
    let o = 1;
    for (let e = el; e; e = e.parentElement) o *= parseFloat(getComputedStyle(e).opacity);
    return o;
  };
  const ascentOf = (cs) => {
    const k = [cs.fontFamily, cs.fontSize, cs.fontWeight, cs.fontStretch, cs.fontStyle].join('|');
    if (ascCache.has(k)) return ascCache.get(k);
    const s = document.createElement('span');
    s.style.fontFamily = cs.fontFamily; s.style.fontSize = cs.fontSize; s.style.fontWeight = cs.fontWeight;
    s.style.fontStretch = cs.fontStretch; s.style.fontStyle = cs.fontStyle; s.style.lineHeight = 'normal';
    s.textContent = 'H';
    const m = document.createElement('span');
    m.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
    s.appendChild(m); probeHost.appendChild(s);
    const r = document.createRange(); r.selectNodeContents(s.firstChild);
    const a = m.getBoundingClientRect().bottom - r.getBoundingClientRect().top;
    s.remove(); ascCache.set(k, a); return a;
  };
  const styleOf = (el) => {
    const cs = getComputedStyle(el);
    const st = {
      family: cs.fontFamily, size: parseFloat(cs.fontSize), weight: parseInt(cs.fontWeight),
      stretch: cs.fontStretch, italic: cs.fontStyle !== 'normal', color: cs.color,
      ls: parseFloat(cs.letterSpacing) || 0, ws: parseFloat(cs.wordSpacing) || 0,
      tt: cs.textTransform, op: opacityOf(el),
      under: (cs.textDecorationLine || '').includes('underline'),
      strike: (cs.textDecorationLine || '').includes('line-through'),
    };
    st.asc = ascentOf(cs);
    const k = JSON.stringify(st);
    if (!styleIdx.has(k)) { styleIdx.set(k, styles.length); styles.push(st); }
    return styleIdx.get(k);
  };
  const ownerInfo = (o) => {
    if (ownerIdx.has(o)) return ownerIdx.get(o);
    const cs = getComputedStyle(o);
    const r = o.getBoundingClientRect();
    const cls = (typeof o.className === 'string' ? o.className : '').trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.');
    owners.push({
      name: o.tagName.toLowerCase() + (cls ? '.' + cls : ''),
      align: cs.textAlign, lh: cs.lineHeight, fs: parseFloat(cs.fontSize),
      x: r.left - sr.left, y: r.top - sr.top, w: r.width, h: r.height,
      pl: parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth),
      pr: parseFloat(cs.paddingRight) + parseFloat(cs.borderRightWidth),
    });
    ownerIdx.set(o, owners.length - 1);
    return owners.length - 1;
  };

  const chars = [];
  const walker = document.createTreeWalker(slide, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let n;
  while ((n = walker.nextNode())) {
    const p = n.parentElement;
    if (!p || p.closest('svg,style,script,input,textarea,select,option,noscript')) continue;
    const pcs = getComputedStyle(p);
    if (pcs.visibility !== 'visible' || pcs.display === 'none') continue;
    const txt = n.nodeValue;
    if (!txt) continue;
    let si = -1, oi = -1;
    for (let i = 0; i < txt.length; i++) {
      let j = i + 1;
      const c = txt.charCodeAt(i);
      if (c >= 0xD800 && c <= 0xDBFF && i + 1 < txt.length) j = i + 2;
      range.setStart(n, i); range.setEnd(n, j);
      const rects = range.getClientRects();
      const ch = txt.slice(i, j);
      i = j - 1;
      if (!rects.length) continue;
      const r = rects[0];
      if (r.width < 0.01 || r.height < 0.01) continue;
      if (si < 0) { si = styleOf(p); oi = ownerInfo(ownerOf(p)); }
      const st = styles[si];
      let shown = /\s/.test(ch) ? ' ' : ch;
      if (st.tt === 'uppercase') shown = shown.toUpperCase();
      else if (st.tt === 'lowercase') shown = shown.toLowerCase();
      chars.push([shown, r.left - sr.left, r.top - sr.top, r.width, r.height, si, oi, r.top - sr.top + st.asc]);
    }
  }
  probeHost.remove();
  return { w: sr.width, h: sr.height, owners, styles, chars };
}
