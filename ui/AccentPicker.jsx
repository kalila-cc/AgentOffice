'use client';

import { useLayoutEffect, useState } from 'react';
import { Palette, ArrowCounterClockwise, Check } from '@phosphor-icons/react';
import './accent.css';

const presets = [
  ['gold', '琥珀金', '#e6a440'],
  ['clay', '赤陶橙', '#c66b49'],
  ['rose', '蔷薇红', '#c45675'],
  ['leaf', '橄榄绿', '#748d43'],
  ['blue', '靛蓝', '#536ec5'],
  ['iris', '鸢尾紫', '#8962bd'],
];
const key = 'office-accent';
const initial = { id: 'gold', custom: '#98653e' };
const valid = (s) => typeof s === 'string' && /^#[a-f0-9]{6}$/i.test(s);
function preference() {
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (valid(saved?.custom) && (saved.id === 'custom' || presets.some(([id]) => id === saved.id)))
      return saved;
  } catch {
    // A malformed preference must not prevent the workspace from loading.
  }
  return initial;
}

export default function AccentPicker() {
  const [choice, setChoice] = useState(preference);
  const [draft, setDraft] = useState(choice.custom);
  const [storageError, setStorageError] = useState(false);
  const selected = presets.find(([id]) => id === choice.id);
  const label = selected?.[1] ?? '自定义';
  const seed = selected?.[2] ?? choice.custom;
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--seed', seed);
    root.dataset.accent = choice.id;
  }, [choice.id, seed]);
  function select(id, custom = choice.custom) {
    const next = { id, custom };
    setDraft(custom);
    setChoice(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setStorageError(false);
    } catch {
      setStorageError(true);
    }
  }
  function edit(value) {
    const hex = value.trim().replace(/^#?/, '#');
    if (valid(hex)) select('custom', hex);
    else setDraft(value);
  }
  return (
    <>
      <button
        type="button"
        className="icon-btn accent-toggle"
        aria-label="主题色"
        title={'主题色 · ' + label}
        popoverTarget="accent-panel"
      >
        <Palette size={19} weight="duotone" />
      </button>
      <div
        id="accent-panel"
        popover="auto"
        role="group"
        aria-label="选择主题色"
        onToggle={(e) => {
          if (e.newState === 'closed') setDraft(choice.custom);
        }}
      >
        <div className="flex items-center justify-between mb-3">
          <h3>主题色</h3>
          <button type="button" className="textbtn" onClick={() => select('gold')}>
            <ArrowCounterClockwise size={14} />
            恢复默认
          </button>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {presets.map(([id, name, color]) => (
            <button
              type="button"
              className="accent-option"
              key={id}
              aria-pressed={id === choice.id}
              onClick={() => select(id)}
            >
              <span className="accent-swatch" style={{ '--swatch': color }}>
                {id === choice.id && <Check size={15} weight="bold" />}
              </span>
              {name}
            </button>
          ))}
        </div>
        <div className="accent-custom flex items-center gap-2">
          <button
            type="button"
            className="flex items-center gap-1"
            aria-pressed={!selected}
            onClick={() => select('custom')}
          >
            自定义{!selected && <Check size={13} weight="bold" />}
          </button>
          <input
            type="color"
            className="ml-auto"
            aria-label="选取自定义颜色"
            value={choice.custom}
            onChange={(e) => select('custom', e.target.value)}
          />
          <input
            className="mono"
            type="text"
            spellCheck={false}
            aria-label="十六进制颜色值"
            value={draft}
            aria-invalid={!valid(draft)}
            placeholder="#98653E"
            onFocus={(e) => e.target.select()}
            onChange={(e) => edit(e.target.value)}
          />
        </div>
        {!valid(draft) && (
          <p role="alert" className="err text-xs mt-2">
            请输入六位颜色值，例如 #A46B38
          </p>
        )}
        {storageError && (
          <p role="alert" className="err text-xs mt-2">
            本次已应用，无法保存到本机。
          </p>
        )}
      </div>
    </>
  );
}
