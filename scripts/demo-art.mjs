/** Rebuild the editable vector screens and gradients. No network or source images. */
import { mkdirSync, writeFileSync } from 'node:fs';
for (const name of ['defaults', 'environments']) mkdirSync('public/' + name, { recursive: true });
function svg(name, w, h, contents) {
  writeFileSync(
    'public/' + name + '.svg',
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
      w +
      '" height="' +
      h +
      '" viewBox="0 0 ' +
      w +
      ' ' +
      h +
      '">\n' +
      contents +
      '\n</svg>\n',
  );
}
const screens = [
  ['phone', 1206, 2622, 0],
  ['duo-wallpaper', 1600, 1125, 0],
  ['cover-wallpaper', 774, 1125, 0],
  ['duo', 1600, 1125, 1],
  ['cover', 774, 1125, 1],
  ['tablet', 2064, 2752, 2],
  ['laptop', 1146, 746, 1],
  ['watch', 375, 407, 2],
];
const colors = [
  ['#272254', '#735498', '#ff8973', '#ffd092', '#a65273', '#673560', '#342253', '#171832'],
  ['#0a2635', '#276076', '#7abda4', '#fff8b5', '#467881', '#27576b', '#193853', '#101b32'],
  ['#361c46', '#932961', '#fa695e', '#ffb66b', '#ab3657', '#6c284c', '#422048', '#15152a'],
];
for (const [name, w, h, i] of screens) {
  const [sky, mid, glow, horizon, ...layers] = colors[i];
  const size = Math.min(w, h),
    sunX = w * 0.62,
    sunY = h * 0.537;
  const output = [
    `<defs><linearGradient id="dusk" x2="0" y2="1"><stop stop-color="${sky}"/><stop offset=".33" stop-color="${mid}"/><stop offset=".51" stop-color="${glow}"/><stop offset=".63" stop-color="${horizon}"/></linearGradient>
 <radialGradient id="bloom"><stop stop-color="#fffcd4" stop-opacity=".9"/><stop offset="1" stop-color="#fff7d0" stop-opacity="0"/></radialGradient></defs>
 <rect width="100%" height="100%" fill="url(#dusk)"/>
 <circle cx="${sunX}" cy="${sunY}" r="${size * 0.39}" fill="url(#bloom)"/>
 <circle cx="${sunX}" cy="${sunY}" r="${size * 0.112}" fill="#fff9d9"/>`,
  ];
  for (let j = 1; j <= 47; j++) {
    output.push(
      `<circle cx="${Math.round(w * (0.5 + 0.495 * Math.sin(j * 124.1)))}" cy="${Math.round(h * 0.4 * (0.5 + 0.5 * Math.sin(j * 55.79)))}" r="${(size * ((j % 5) + 1) * 0.00036).toFixed(2)}" opacity=".55" fill="#fff6ef"/>`,
    );
  }
  const hills = [
    'M0 550 Q95 469 221 532 T452 590 T677 575 T1000 462',
    'M0 698 Q152 611 289 639 T592 618 T1000 577',
    'M0 586 Q195 617 325 691 T662 736 T1000 690',
    'M0 817 C225 849 533 825 778 698 Q897 632 1000 646',
  ];
  output.push(`<g transform="scale(${w / 1000} ${h / 1000})">`);
  hills.forEach((path, j) => output.push(`<path fill="${layers[j]}" d="${path} V1000H0Z"/>`));
  output.push('</g>');
  const headline = i === 1 ? 'Tide' : '19:42';
  const caption = i === 1 ? 'COASTAL FORECAST' : 'DUSK    /    01';
  const center = w * (w > h ? 0.285 : 0.5);
  output.push(`<g fill="#fff8ee" font-family="sans-serif" text-anchor="middle">
  <text x="${center}" y="${h * 0.179}" font-size="${size * 0.025}" letter-spacing="${size * 0.007}">${caption}</text>
  <text x="${center}" y="${h * 0.195 + size * 0.148}" font-weight="300" font-size="${size * 0.173}" letter-spacing="${-size * 0.008}">${headline}</text>
 </g>`);
  svg('defaults/' + name, w, h, output.join('\n'));
}
for (const [name, a, b, c] of [
  ['chalk', '#fafafa', '#e0e4eb', '#acaeba'],
  ['travertine', '#fee6cf', '#d8bba4', '#89685a'],
  ['titanium', '#939ba6', '#424c55', '#1e2530'],
  ['biscayne', '#f4f2d6', '#81c3bf', '#135166'],
  ['shoji', '#f3ead2', '#dec39d', '#ae765e'],
  ['glacier', '#ecf9ff', '#bccce0', '#6f91ba'],
  ['cirrus', '#e7ded1', '#b5b4da', '#5d6384'],
]) {
  svg(
    'environments/' + name,
    1536,
    1536,
    `<defs>
 <linearGradient id="fade" x2=".65" y2=".85"><stop stop-color="${a}"/><stop offset=".72" stop-color="${b}"/><stop offset="1" stop-color="${c}"/></linearGradient>
 <linearGradient id="beam" x2=".8" y2=".46"><stop stop-color="white" stop-opacity="0"/><stop offset=".42" stop-color="white" stop-opacity=".16"/><stop offset=".47" stop-color="white" stop-opacity=".04"/><stop offset=".55" stop-color="white" stop-opacity=".15"/><stop offset=".58" stop-color="white" stop-opacity="0"/></linearGradient>
 </defs><rect width="100%" height="100%" fill="url(#fade)"/><rect width="100%" height="100%" fill="url(#beam)"/>`,
  );
}
