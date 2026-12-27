import React, { memo, useEffect, useRef } from 'react';

// The same local palette gives each team member a distinct, stable portrait.
const swatches = [
  ['ecba65', '413438', '76453a', 'fca961', '35505c'],
  ['ee9e76', '8c3c32', 'c45935', 'ffaf5d', 'f6d497'],
  ['91b2ce', '1b344e', '375a79', '6398b4', '43608b'],
  ['dfa2a9', '773949', 'b4526a', 'fb91a0', 'f3e1af'],
  ['92bdac', '3c5141', '4b8267', '7fc78d', 'b47546'],
  ['8faed1', '334164', '53729f', '89b0d5', '4d6084'],
  ['aacdcd', '23464a', '2b6c6d', '60a29c', 'e5ad61'],
  ['cdc299', '512e2a', '864635', 'bd6e46', '687253'],
  ['9ba9c3', '545572', '797da5', 'adb4da', '444b67'],
  ['b0b3d4', '57415a', '8d5570', 'd28391', '432c52'],
  ['edad85', '9e4933', 'd87539', 'ffb561', '4a716c'],
  ['8fbdbd', '66717c', 'a9b5c1', 'f1f6e9', '455c65'],
];
export const Portrait = memo(function Portrait({ index: n = 0, size = 36 }) {
  const [bg, d, h, l, coat] = swatches[n % swatches.length].map((x) => '#' + x);
  const out = '#302537',
    skin = n % 6 === 4 ? '#df966b' : '#ffcc97',
    shade = n % 6 === 4 ? '#b76646' : '#df895e';
  const bun = n % 6 === 1 || n % 6 === 3,
    long = bun || n % 5 === 4,
    specs = n % 6 === 5 || n % 6 === 2;
  const bangs = [
    'M4 7h1V5h3V4h7v1h2v4h-2V8h-2V7h-2v2H9V8H8v2H6v2H4Z',
    'M4 8h1V6h2V5h8v1h2v4h-2V8h-1v1H9V8H8v2H6v2H4Z',
    'M4 7h2V5h6V4h3v1h2v5h-2V8h-2V7h-2v1H9v1H7v2H5Z',
    'M4 6h3V5h8v1h2v5h-2V9h-2V7h-1v2H8V8H7v3H5v1H4Z',
  ][n % 4];
  return (
    <svg
      className="avatar"
      aria-hidden="true"
      viewBox="0 0 20 20"
      width={size}
      height={size}
      shapeRendering="crispEdges"
    >
      <rect width="20" height="20" fill={bg} />
      <path fill="#fff" opacity=".23" d="M0 0h14v2H8v2H4v3H2v4H0Z" />
      {bun && (
        <>
          <path fill={out} d="M3 1h4v1h1v4H7v1H2V6H1V3h1V2h1z" />
          <path fill={h} d="M3 2h4v4H2V3h1z" />
          <path fill={l} d="M3 2h3v1H3z" />
        </>
      )}
      <path fill={out} d="M5 5V4h2V3h5V2h2v1h2v2h2v9h-2v2h-2v1H6v-2H4v-1H3V7h1V5Z" />
      {long && <path fill={d} d="M3 10h3v7H2v-2h1zm12-1h3v6h1v3h-4z" />}
      <path fill={out} d="M2 20v-2h2v-1h3v-2h7v2h2v1h2v2Z" />
      <path fill={coat} d="M3 20v-2h4v-1h7v1h2v2Z" />
      <path fill="#fff2ca" d="M7 17h2v1h4v-1h1v2h-2v1h-2v-1H8Z" />
      <path fill={d} d="M5 6h2V4h5V3h2v1h2v2h1v7H5v-1H4V7h1Z" />
      <path fill={shade} d="M7 7h9v7h-2v2H9v-1H7v-2H5v-3h2Z" />
      <path fill={skin} d="M8 7h7v1h1v6h-2v1H9v-1H8Z" />
      <path fill={h} d={bangs} />
      <path fill={l} d={n % 2 ? 'M6 5h2V4h4v1H9v1H6zm7 0h2v1h-2z' : 'M5 7h1V6h2V5h5v1H9v1H7v1H5zm8-3h2v1h-2z'} />
      <path fill={out} d="M9 10h1v2H9zm5 0h1v2h-1z" />
      <path fill={shade} d="M8 12h2v1H8zm6 0h2v1h-2z" />
      <path fill="#8f493b" d="M11 13h2v1h-2z" />
      {specs && (
        <path
          d="M6 10h2v-1h3v1h2V9h3v1h1v2h-1v1h-3v-1h-1v-1h-1v1h-1v1H8v-1H7v-1H6zm2 0v2h2v-2zm5 0v2h3v-2z"
          fillRule="evenodd"
          fill="#292339"
        />
      )}
      {n % 6 === 0 && <path fill="#ffc559" d="M4 10h1v3H4zm3 8h1v2H7z" />}
      {n % 6 === 4 && (
        <>
          <path fill="#f3d89a" d="M5 5h11V4h-1V3H7v1H5ZM2 6h17v2H2Z" />
          <path fill="#955641" d="M5 5h11v1H5z" />
        </>
      )}
    </svg>
  );
});

export function ProjectCover({ project, demo = false }) {
  const [failed, setFailed] = React.useState('');
  const src = project.cover && 'agentoffice-cover://local/' + project.id + '/' + project.cover.revision;
  if (!src || failed === src) return <Panorama variant={demo ? 0 : project.name.length % 3} />;
  return (
    <img
      key={src}
      className="panorama project-cover"
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      onError={() => setFailed(src)}
    />
  );
}

// Pixel panorama for the project inspector, drawn once per palette without a network request.
export const Panorama = memo(function Panorama({ variant = 0 }) {
  const ref = useRef(null);
  useEffect(() => {
    const ctx = ref.current.getContext('2d'),
      W = 300,
      H = 100;
    let rand = 7637 + variant * 127;
    const random = () => {
      rand = (rand * 16807) % 2147483647;
      return rand / 2147483647;
    };
    function box(x, y, w, h, c) {
      ctx.fillStyle = c;
      ctx.fillRect(Math.floor(x), Math.floor(y), Math.ceil(w), Math.ceil(h));
    }
    const color = [
      ['#586285', '#bf8188', '#f1a369', '#ffd38c', '#fff4bf'],
      ['#284459', '#3e8186', '#76b8ab', '#f4d699', '#fff1c7'],
      ['#3e416a', '#7778a5', '#d98881', '#ffa87b', '#fff4c8'],
    ][variant % 3];
    const g = ctx.createLinearGradient(0, 0, 0, 67);
    color.slice(0, 4).forEach((s, i) => g.addColorStop(i / 3, s));
    box(0, 0, W, H, g);
    for (let i = 0; i < 65; i++) box(random() * W, random() * 28, 1, 1, random() < 0.35 ? '#fed690' : '#ffffff75');
    const sun = 188;
    for (let y = -15; y <= 15; y++) {
      let a = Math.round(Math.sqrt(15 * 15 - y * y));
      box(sun - a, y + 40, 2 * a, 1, color[4]);
    }
    const cloud = (x, y, w, c) => {
      for (let j = 0; j < 5; j++) {
        let a = random() * 0.6 * w,
          b = random() * w * 0.12;
        box(x + a, y - b, w * 0.4, b + 1, c);
      }
      box(x - 5, y + 2, w + 14, 1, c);
    };
    for (let i = 0; i < 17; i++)
      cloud(random() * 340 - 49, 10 + random() * 38, random() * 34 + 11, i % 3 ? '#ffe3b75b' : '#6654725b');
    for (let k = 0; k < 3; k++) {
      const heights = Array.from({ length: 18 }, () => random() * 15);
      for (let x = 0; x < W; x++) {
        let t = x / 20,
          a = Math.floor(t),
          v = t - a,
          y =
            59 +
            8 * k +
            heights[a] * (1 - v) +
            heights[a + 1] * v -
            (27 * Math.abs(x - sun)) / 185 +
            Math.sin(x * 0.16) * 3 +
            random() * 2;
        box(x, y, 1, H, ['#b16f71', '#755671', '#514969'][k]);
      }
    }
    box(0, 73, W, 27, '#d5886c');
    for (let j = 0; j < 180; j++) {
      let y = random() * 26;
      box(random() * W, 73 + y, 4 + random() * 19, 1, j % 2 ? '#f9b175' : '#ae6768');
      box(sun + (random() - 0.6) * (24 + y), 73 + y, random() * 12, 1, '#ffe294');
    }
    const pine = (x, y, h, c) => {
      for (let k = 0; k < h; k++) {
        const w = (k / h) * h * 0.25 * (1 - 0.34 * ((k % 5) / 5));
        box(x - w, y - h + k, w * 2 + 1, 1, c);
      }
    };
    for (let k = 0; k < 2; k++)
      for (let x = 0; x < W; x++) {
        const y =
          83 + k * 9 - 15 * Math.cos(x / 70) - 35 * Math.pow(x / 300, 6) + Math.sin(x * 0.13) * 1.5 + random();
        box(x, y, 1, 45, k ? '#26283d' : '#463750');
        if (random() < 0.4) pine(x, y, random() * (x > 243 ? 26 : 11), k ? '#26283d' : '#463750');
      }
    function island(x, y, s) {
      for (let j = -s; j <= s; j++) {
        const dy = Math.round(Math.abs(j) * 0.12 + random() * 2);
        box(x + j, y + dy, 1, 1 + (s - Math.abs(j)) * (0.77 + random() * 0.44), j > 0 ? '#5c4053' : '#39324a');
        box(x + j, y + dy, 1, 2, j > s * 0.2 ? '#f7b263' : '#91615d');
      }
      for (let j = 0; j < s / 4; j++) {
        const a = x - s + random() * s * 2;
        pine(a, y + Math.abs(a - x) * 0.11 + 1, random() * s * 0.65 + 2, '#323047');
      }
    }
    island(85, 50, 34);
    island(230, 49, 11);
    island(135, 57, 7);
    for (let i = 0; i < 3; i++) box(98 + i * 2, 53, 1, 23 - i * 4, ['#fdba82', '#fff0be', '#df8d68'][i]);
    // Beacon, sunlit windows, antenna and pennant.
    box(77, 26, 11, 26, '#282b43');
    box(84, 27, 4, 24, '#bb6654');
    box(79, 20, 8, 8, '#30283b');
    box(80, 21, 6, 5, '#ffbc56');
    box(82, 21, 1, 5, '#603c43');
    box(76, 26, 14, 2, '#252338');
    for (let i = 0; i < 6; i++) box(82 - i, 15 + i, 2 * i + 2, 1, '#332738');
    box(82, 6, 1, 11, '#312638');
    box(83, 7, 7, 3, '#ff8850');
    box(88, 8, 5, 3, '#f98652');
    box(80, 31, 2, 3, '#f3b877');
    box(85, 39, 2, 3, '#f7bf6e');
    box(68, 43, 11, 8, '#2a2838');
    for (let i = 0; i < 5; i++) box(73 - i, 39 + i, i * 2 + 2, 1, '#382f44');
    box(72, 46, 3, 2, '#ffb45f');
    pine(62, 53, 22, '#2a283e');
    pine(104, 53, 15, '#393049');
    for (let i = 0; i < 14; i++) {
      box(random() * W, 94 + random() * 6, random() * 6, 1, '#925349');
    }
    for (let [x, y] of [
      [128, 28],
      [137, 24],
      [150, 32],
      [154, 26],
    ]) {
      box(x, y, 2, 1, '#5c3f52');
      box(x + 2, y + 1, 2, 1, '#5c3f52');
      box(x + 4, y, 2, 1, '#5c3f52');
    }
  }, [variant]);
  return <canvas aria-hidden="true" width="300" height="100" ref={ref} className="panorama" />;
});
