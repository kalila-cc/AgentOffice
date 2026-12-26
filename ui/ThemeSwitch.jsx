'use client';

import { MoonStars, Sun } from '@phosphor-icons/react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';

export default function ThemeSwitch({ theme, onChange }) {
  const dark = theme === 'dark';
  const reducedMotion = useReducedMotion();
  const current = dark ? '深色' : '浅色';
  const next = dark ? '浅色' : '深色';
  const Icon = dark ? MoonStars : Sun;
  return (
    <button
      type="button"
      role="switch"
      aria-label="深色模式"
      aria-checked={dark}
      title={`当前为${current}模式，点击切换至${next}模式`}
      className="theme-switch inline-flex shrink-0 items-center rounded-full"
      onClick={() => onChange(dark ? 'light' : 'dark')}
    >
      <motion.span
        className="theme-thumb relative grid shrink-0 place-items-center rounded-full"
        layout="position"
        layoutDependency={theme}
        transition={{ type: 'spring', stiffness: 540, damping: 36 }}
        aria-hidden="true"
      >
        <Icon size={17} weight="fill" />
      </motion.span>
      <AnimatePresence initial={false}>
        <motion.span
          key={theme}
          className="flex-1 text-center"
          initial={reducedMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.12, duration: 0.1 }}
        >
          {current}
        </motion.span>
      </AnimatePresence>
    </button>
  );
}
