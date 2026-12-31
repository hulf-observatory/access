// The walk animation and the "only the walk area" view of a pinned spot. It sits beside the app's own code:
//  1. when a spot is pinned, thin grey lines run outward from the dot along the streets (shortest way along the
//     street lines already on the map), and the 5, 10 and 15 minute walk areas appear as the lines reach them;
//  2. while a spot is pinned, everything outside its walk area is hidden, and the street and layer menus and
//     the legend step back (body.spot-pinned, see css/style.css).
// No animation when the visitor's device asks for reduced motion.
const map = () => window._map;
const STILL = matchMedia('(prefers-reduced-motion: reduce)').matches;
const RING_O = { 5: 0.85, 10: 0.7, 15: 1 };
const M_PER_MIN = 75, REACH = 15 * M_PER_MIN, TIME = 900;   // metres drawn, and how long the run takes (ms)
const EMPTY = { type: 'FeatureCollection', features: [] };
let raf = 0, fade = 0;

function ready() {
  const m = map();
  if (!m || !m.getLayer('wsp-fill') || !m.getLayer('pin-ring')) return false;
  if (!m.getSource('anim-walk')) {
    // a white sheet over the streets and icons while the lines run, so the growing lines are all you see
    const L = m.getStyle().layers, i = L.findIndex((l) => l.id === 'focus-mask');
    m.addSource('anim-veil', { type: 'geojson', data: { type: 'Feature', properties: {},
      geometry: { type: 'Polygon', coordinates: [[[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]]] } } });
    m.addLayer({ id: 'anim-veil', type: 'fill', source: 'anim-veil',
      paint: { 'fill-color': '#FFFFFF', 'fill-opacity': 0, 'fill-opacity-transition': { duration: 200 } } }, L[i + 1]?.id);
    m.addSource('anim-walk', { type: 'geojson', data: EMPTY });
    const lay = { 'line-cap': 'round', 'line-join': 'round' }, none = ['<=', ['get', 'd'], 0];
    // the streets already walked: thin grey
    m.addLayer({ id: 'anim-walk', type: 'line', source: 'anim-walk', filter: none, layout: lay,
      paint: { 'line-color': '#374151', 'line-width': ['interpolate', ['linear'], ['zoom'], 13, 0.8, 16, 1.6],
               'line-opacity': 1, 'line-opacity-transition': { duration: 400 } } }, 'pin-ring');
  }
  return true;
}

const WORLD = [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]];
// the white sheet, with a hole the shape of the walk area reached so far (5, 10 or 15 minutes)
function veil(upTo) {
  const m = map(), f = (m.getSource('walkshed-pin').serialize().data.features || []).find((x) => x.properties.band === upTo);
  const holes = f ? f.geometry.coordinates.map((p) => p[0]) : [];
  m.getSource('anim-veil').setData({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [WORLD, ...holes] } });
  if (m.getLayer('near-labels')) m.setLayoutProperty('near-labels', 'visibility', upTo >= 15 ? 'visible' : 'none');
}

function show(upTo) {
  const m = map();
  veil(upTo);
  m.setFilter('wsp-fill', ['<=', ['get', 'band'], upTo]);
  for (const b of [5, 10, 15]) m.setPaintProperty(`wsp-line-${b}`, 'line-opacity', b <= upTo ? RING_O[b] : 0);
  m.setLayoutProperty('wsp-ring-labels', 'visibility', upTo >= 15 ? 'visible' : 'none');
}

const metres = (a, b) => {
  const dx = (a[0] - b[0]) * 111320 * Math.cos((a[1] + b[1]) / 2 * Math.PI / 180), dy = (a[1] - b[1]) * 110574;
  return Math.sqrt(dx * dx + dy * dy);
};

// street pieces near the pin, each with its walking distance from the pin along the streets
function walkLines(pin) {
  const m = map(), key = (c) => Math.round(c[0] * 5e4) + ',' + Math.round(c[1] * 5e4);
  const pt = new Map(), adj = new Map(), seen = new Set(), segs = [];
  // the three walk areas of this spot, as the atlas worked them out
  const rings = {};
  for (const f of m.getSource('walkshed-pin').serialize().data.features || []) rings[f.properties.band] = f.geometry.coordinates.map((p) => p[0]);
  if (!rings[15]) return [];
  let FAR = 0;
  for (const r of rings[15]) for (const c of r) FAR = Math.max(FAR, metres(c, pin));
  FAR += 50;
  const inside = (c, rs) => !!rs && rs.some((r) => { let on = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [xi, yi] = r[i], [xj, yj] = r[j];
      if ((yi > c[1]) !== (yj > c[1]) && c[0] < (xj - xi) * (c[1] - yi) / (yj - yi) + xi) on = !on; }
    return on; });
  const add = (a, b) => {
    if (metres(a, pin) > FAR && metres(b, pin) > FAR) return;
    const ka = key(a), kb = key(b);
    if (ka === kb) return;
    const id = ka < kb ? ka + '|' + kb : kb + '|' + ka;
    if (seen.has(id)) return;
    seen.add(id);
    const w = metres(a, b);
    pt.set(ka, a); pt.set(kb, b);
    (adj.get(ka) || adj.set(ka, []).get(ka)).push([kb, w]);
    (adj.get(kb) || adj.set(kb, []).get(kb)).push([ka, w]);
    segs.push([ka, kb]);
  };
  for (const f of m.querySourceFeatures('streets', { sourceLayer: 'streets' })) {
    const g = f.geometry, lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
    for (const l of lines) for (let i = 1; i < l.length; i++) add(l[i - 1], l[i]);
  }
  let start = null, best = 400;                       // nearest street corner to the pin
  for (const [k, c] of pt) { const d = metres(c, pin); if (d < best) { best = d; start = k; } }
  if (!start) return [];
  const dist = new Map([[start, 0]]), heap = [[0, start]];
  const push = (e) => { heap.push(e); let i = heap.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop();
    if (heap.length) { heap[0] = last; let i = 0;
      for (;;) { let s = i; const l = 2 * i + 1, r = l + 1;
        if (l < heap.length && heap[l][0] < heap[s][0]) s = l;
        if (r < heap.length && heap[r][0] < heap[s][0]) s = r;
        if (s === i) break; [heap[s], heap[i]] = [heap[i], heap[s]]; i = s; } }
    return top; };
  while (heap.length) {
    const [d, k] = pop();
    if (d > dist.get(k) || d > 2 * FAR) continue;
    for (const [n, w] of adj.get(k) || []) {
      const nd = d + w;
      if (nd < (dist.get(n) ?? Infinity)) { dist.set(n, nd); push([nd, n]); }
    }
  }
  // Keep only the streets inside the 15 minute area, and time each one so the lines fill the 5 minute area in
  // the first third of the run, the 10 minute area in the second and the 15 minute area in the last. This way
  // the lines and the areas always agree, at every spot.
  const rows = [];
  for (const [a, b] of segs) {
    const A = pt.get(a), B = pt.get(b), mid = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2];
    if (!inside(mid, rings[15])) continue;
    const da = dist.get(a), db = dist.get(b);
    const d = da != null && db != null ? Math.max(da, db) : metres(mid, pin) * 1.3;   // a street the lines could not reach: straight distance
    rows.push({ A, B, d, band: inside(mid, rings[5]) ? 0 : inside(mid, rings[10]) ? 1 : 2 });
  }
  const lo = [Infinity, Infinity, Infinity], hi = [0, 0, 0];
  for (const r of rows) { lo[r.band] = Math.min(lo[r.band], r.d); hi[r.band] = Math.max(hi[r.band], r.d); }
  return rows.map((r) => ({ type: 'Feature',
    properties: { d: (r.band + (r.d - lo[r.band]) / ((hi[r.band] - lo[r.band]) || 1)) / 3 * REACH },
    geometry: { type: 'LineString', coordinates: [r.A, r.B] } }));
}

function spread() {
  if (!ready()) return;
  const m = map();
  cancelAnimationFrame(raf); clearTimeout(fade);
  const feats = STILL ? [] : walkLines(window._pinnedCoords);
  if (!feats.length) { m.getSource('anim-walk').setData(EMPTY); m.setPaintProperty('anim-veil', 'fill-opacity', 0); show(15); return; }   // no motion wanted, or no streets loaded
  m.getSource('anim-walk').setData({ type: 'FeatureCollection', features: feats });
  m.setPaintProperty('anim-walk', 'line-opacity', 0.85);
  m.setPaintProperty('anim-veil', 'fill-opacity', 0.94);
  show(0);
  const t0 = performance.now();
  let shown = 0;
  const step = (t) => {
    const k = Math.min(1, (t - t0) / TIME), cur = k * REACH;
    m.setFilter('anim-walk', ['<=', ['get', 'd'], cur]);
    const upTo = cur >= 10 * M_PER_MIN ? 15 : cur >= 5 * M_PER_MIN ? 10 : 5;   // each area opens as the lines enter it
    if (upTo !== shown) { shown = upTo; show(upTo); }
    if (k < 1) raf = requestAnimationFrame(step);
    else fade = setTimeout(() => { m.setPaintProperty('anim-walk', 'line-opacity', 0);
      m.setPaintProperty('anim-veil', 'fill-opacity', 0); }, 250);   // lines fade, the coloured streets stay
  };
  raf = requestAnimationFrame(step);
}
// the app sends this at the end of every pin, once the walk areas are on the map
window.addEventListener('walkatlas:opensheet', spread);

// hide what lies outside the pinned walk area (the white mask over it goes from see-through to solid)
let was = null;
setInterval(() => {
  const m = map();
  if (!m || !m.getLayer('focus-mask')) return;
  const pinned = !!window._pinnedCell && window._view === 'explore';
  if (pinned === was) return;
  was = pinned;
  if (m._maskIdle == null) m._maskIdle = m.getPaintProperty('focus-mask', 'fill-opacity');
  m.setPaintProperty('focus-mask', 'fill-opacity', pinned ? 0.92 : m._maskIdle);
  if (!pinned && m.getSource('anim-walk')) { cancelAnimationFrame(raf); clearTimeout(fade); m.getSource('anim-walk').setData(EMPTY); m.setPaintProperty('anim-veil', 'fill-opacity', 0); }
  document.body.classList.toggle('spot-pinned', pinned);
}, 250);
