'use client';

import { useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { Palette, ArrowCounterClockwise, Check, DropHalf } from '@phosphor-icons/react';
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
const initial = { id: 'gold', custom: '#98653e', glass: true };
const opaque = window.matchMedia('(prefers-reduced-transparency: reduce), (forced-colors: active)');
function watchTransparency(change) {
  opaque.addEventListener('change', change);
  return () => opaque.removeEventListener('change', change);
}
const valid = (s) => typeof s === 'string' && /^#[a-f0-9]{6}$/i.test(s);
function preference() {
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (valid(saved?.custom) && (saved.id === 'custom' || presets.some(([id]) => id === saved.id)))
      return { id: saved.id, custom: saved.custom, glass: saved.glass !== false };
  } catch {
    // A malformed preference must not prevent the workspace from loading.
  }
  return initial;
}

export default function AccentPicker() {
  const [choice, setChoice] = useState(preference);
  const [draft, setDraft] = useState(choice.custom);
  const [storageError, setStorageError] = useState(false);
  const solid = useSyncExternalStore(watchTransparency, () => opaque.matches);
  const glass = choice.glass && !solid;
  const selected = presets.find(([id]) => id === choice.id);
  const label = selected?.[1] ?? '自定义';
  const seed = selected?.[2] ?? choice.custom;
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--seed', seed);
    root.dataset.accent = choice.id;
    root.dataset.glass = glass ? 'on' : 'off';
  }, [choice.id, glass, seed]);
  function save(next) {
    setChoice(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setStorageError(false);
    } catch {
      setStorageError(true);
    }
  }
  function select(id, custom = choice.custom) {
    setDraft(custom);
    save({ ...choice, id, custom });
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
        <button
          type="button"
          role="switch"
          aria-checked={glass}
          disabled={solid}
          aria-label="角色卡片液态玻璃"
          className="glass-switch flex w-full items-center gap-3 text-left"
          onClick={() => save({ ...choice, glass: !choice.glass })}
        >
          <DropHalf size={20} weight="duotone" className="shrink-0" />
          <span>
            <b>液态玻璃</b>
            <span className="block text-muted text-xs mt-0.5">
              {solid ? '系统设置已关闭透明效果' : '仅用于架构图中的角色卡片'}
            </span>
          </span>
          <span className="glass-track ml-auto shrink-0" aria-hidden="true" />
        </button>
        {storageError && (
          <p role="alert" className="err text-xs mt-2">
            本次已应用，无法保存到本机。
          </p>
        )}
      </div>
    </>
  );
}
