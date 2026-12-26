'use client';

import { memo, useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion, useSpring, useTransform } from 'framer-motion';
import './glass.css';

const reflection = { stiffness: 490, damping: 39, mass: 0.8, restDelta: 0.001 };

// Bake one direction field for the whole chart. Red and green encode the
// inward normal along the rounded rim. Half intensity leaves the center flat.
let cachedMap;
function lensMap() {
  if (cachedMap) return cachedMap;
  // The reference size lies between the compact worker and taller lead cards.
  const width = 250, height = 104, radius = 17, bevel = 9;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return null;
  const pixels = context.createImageData(width, height);
  for (let y = 0; y < height; y++) {
    const dy = Math.max(0, radius - Math.min(y + 0.5, height - y - 0.5));
    for (let x = 0; x < width; x++) {
      const dx = Math.max(0, radius - Math.min(x + 0.5, width - x - 0.5));
      const length = Math.hypot(dx, dy);
      const curve = Math.max(0, 1 - Math.abs(radius - length) / bevel);
      const strength = 127 * curve * curve / (length || 1);
      const i = 4 * (y * width + x);
      pixels.data[i] = 128 + (x < width / 2 ? dx : -dx) * strength;
      pixels.data[i + 1] = 128 + (y < height / 2 ? dy : -dy) * strength;
      pixels.data[i + 3] = 255;
    }
  }
  context.putImageData(pixels, 0, 0);
  cachedMap = canvas.toDataURL();
  return cachedMap;
}

export const GlassOptics = memo(function GlassOptics() {
  const [field] = useState(lensMap);
  if (!field) return null;
  return (
    <svg width="0" height="0" className="absolute pointer-events-none" aria-hidden="true">
      <defs>
        <filter id="role-lens" x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
          {/* Omit percentage sizes. They resolve against the zero-size SVG instead of the card. */}
          <feImage href={field} preserveAspectRatio="none" result="offsets" />
          <feDisplacementMap in="SourceGraphic" in2="offsets" scale="24" xChannelSelector="R" yChannelSelector="G" />
        </filter>
      </defs>
    </svg>
  );
});

// Move only the reflection. Both the pointer and the card bounds are in viewport
// coordinates, so the highlight stays under the pointer at any tree zoom.
export const RoleGlass = memo(function RoleGlass() {
  const lens = useRef(null);
  const reduced = useReducedMotion();
  const u = useSpring(0.5, reflection);
  const v = useSpring(0.5, reflection);
  const x = useTransform(u, [0, 1], ['-50%', '50%']);
  const y = useTransform(v, [0, 1], ['-50%', '50%']);
  useEffect(() => {
    if (reduced) return;
    const card = lens.current.parentElement;
    const reflect = (event) => {
      if (event.pointerType === 'touch' || document.documentElement.dataset.glass !== 'on') return;
      const box = card.getBoundingClientRect();
      const update = event.type === 'pointerenter' ? 'jump' : 'set';
      u[update]((event.clientX - box.left) / box.width);
      v[update]((event.clientY - box.top) / box.height);
    };
    card.addEventListener('pointerenter', reflect);
    card.addEventListener('pointermove', reflect);
    return () => {
      card.removeEventListener('pointerenter', reflect);
      card.removeEventListener('pointermove', reflect);
    };
  }, [reduced, u, v]);
  return (
    <span ref={lens} aria-hidden="true" className="role-glass">
      {!reduced && (
        <>
          <motion.span className="lens-flare" style={{ x, y }} />
          <motion.span className="lens-glint" style={{ x }} />
        </>
      )}
    </span>
  );
});
