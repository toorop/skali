import { Plus, X } from 'lucide-react';
import React, { useMemo, useRef, useState } from 'react';

interface TagInputProps {
  value: string[];
  suggestions: string[];
  onChange: (tags: string[]) => void;
  placeholder?: string;
  createLabel: (tag: string) => string;
  removeAriaLabel: (tag: string) => string;
}

function normalizeTag(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

type DropdownItem = { kind: 'existing'; label: string } | { kind: 'create'; label: string };

export function TagInput({
  value,
  suggestions,
  onChange,
  placeholder,
  createLabel,
  removeAriaLabel,
}: TagInputProps) {
  const [input, setInput] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const selectedNormSet = useMemo(() => new Set(value.map(normalizeTag)), [value]);

  const trimmedInput = input.trim();
  const normalizedQuery = normalizeTag(trimmedInput);

  const filteredSuggestions = useMemo(() => {
    return suggestions.filter((s) => {
      const norm = normalizeTag(s);
      if (!norm || selectedNormSet.has(norm)) return false;
      if (!normalizedQuery) return true;
      return norm.includes(normalizedQuery);
    });
  }, [suggestions, selectedNormSet, normalizedQuery]);

  const items: DropdownItem[] = useMemo(() => {
    const list: DropdownItem[] = filteredSuggestions.map((label) => ({
      kind: 'existing',
      label,
    }));
    const exactMatchExists =
      normalizedQuery.length > 0 &&
      (selectedNormSet.has(normalizedQuery) ||
        filteredSuggestions.some((s) => normalizeTag(s) === normalizedQuery));
    if (trimmedInput.length > 0 && !exactMatchExists) {
      list.push({ kind: 'create', label: trimmedInput });
    }
    return list;
  }, [filteredSuggestions, normalizedQuery, selectedNormSet, trimmedInput]);

  const clampedActiveIndex = items.length > 0 ? Math.min(activeIndex, items.length - 1) : -1;

  const commitTags = (rawTags: string[]) => {
    const next = [...value];
    const seen = new Set(value.map(normalizeTag));
    let changed = false;

    for (const raw of rawTags) {
      const clean = raw.trim();
      const norm = normalizeTag(clean);
      if (!clean || !norm || seen.has(norm)) continue;
      // Preserve canonical casing/accents if an existing suggestion matches identically
      const canonical = suggestions.find((s) => normalizeTag(s) === norm) ?? clean;
      next.push(canonical);
      seen.add(norm);
      changed = true;
    }

    if (changed) {
      onChange(next);
    }
  };

  const handleSelectItem = (item: DropdownItem) => {
    commitTags([item.label]);
    setInput('');
    setActiveIndex(0);
    setOpen(true);
    inputRef.current?.focus();
  };

  const handleRemove = (idx: number) => {
    onChange(value.filter((_, i) => i !== idx));
    inputRef.current?.focus();
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextVal = e.target.value;
    if (nextVal.includes(',')) {
      const parts = nextVal.split(',');
      const trailing = parts.pop() ?? '';
      commitTags(parts);
      setInput(trailing);
    } else {
      setInput(nextVal);
    }
    setOpen(true);
    setActiveIndex(0);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      if (items.length > 0) {
        setActiveIndex((prev) => (prev + 1) % items.length);
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(true);
      if (items.length > 0) {
        setActiveIndex((prev) => (prev - 1 + items.length) % items.length);
      }
      return;
    }

    if (e.key === 'Escape') {
      if (open) {
        e.preventDefault();
        setOpen(false);
      }
      return;
    }

    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      if (open && clampedActiveIndex >= 0 && items[clampedActiveIndex] && trimmedInput.length > 0) {
        handleSelectItem(items[clampedActiveIndex]!);
      } else if (
        e.key === 'Enter' &&
        open &&
        clampedActiveIndex >= 0 &&
        items[clampedActiveIndex] &&
        trimmedInput.length === 0
      ) {
        handleSelectItem(items[clampedActiveIndex]!);
      } else if (trimmedInput.length > 0) {
        commitTags([trimmedInput]);
        setInput('');
        setActiveIndex(0);
      }
      return;
    }

    if (e.key === 'Tab' && trimmedInput.length > 0) {
      e.preventDefault();
      if (open && clampedActiveIndex >= 0 && items[clampedActiveIndex]) {
        handleSelectItem(items[clampedActiveIndex]!);
      } else {
        commitTags([trimmedInput]);
        setInput('');
        setActiveIndex(0);
      }
      return;
    }

    if (e.key === 'Backspace' && input.length === 0 && value.length > 0) {
      e.preventDefault();
      onChange(value.slice(0, -1));
    }
  };

  const handleBlur = (e: React.FocusEvent<HTMLDivElement>) => {
    if (containerRef.current?.contains(e.relatedTarget as Node | null)) {
      return;
    }
    if (trimmedInput.length > 0) {
      commitTags([trimmedInput]);
      setInput('');
    }
    setOpen(false);
  };

  return (
    <div ref={containerRef} onBlur={handleBlur} className="relative">
      <div
        onClick={() => inputRef.current?.focus()}
        className="flex min-h-[42px] w-full flex-wrap items-center gap-1.5 rounded-md border bg-[var(--bg)] px-2.5 py-1.5 text-sm focus-within:ring-1 focus-within:ring-[var(--accent)]"
      >
        {value.map((tag, idx) => (
          <span
            key={`${tag}-${idx}`}
            className="inline-flex items-center gap-1 rounded-md border bg-[var(--surface)] px-2 py-0.5 text-xs text-[var(--fg)]"
          >
            <span>{tag}</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleRemove(idx);
              }}
              aria-label={removeAriaLabel(tag)}
              className="rounded p-0.5 text-[var(--muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--fg)]"
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          type="text"
          value={input}
          onChange={handleInputChange}
          onFocus={() => {
            setOpen(true);
            setActiveIndex(0);
          }}
          onKeyDown={handleKeyDown}
          placeholder={value.length === 0 ? placeholder : ''}
          aria-autocomplete="list"
          aria-expanded={open && items.length > 0}
          className="min-w-[120px] flex-1 bg-transparent py-0.5 text-sm text-[var(--fg)] outline-none placeholder:text-[var(--muted)]/60"
        />
      </div>

      {open && items.length > 0 && (
        <ul
          role="listbox"
          className="absolute z-30 mt-1 max-h-52 w-full overflow-y-auto rounded-md border bg-[var(--surface)] p-1 shadow-xl"
        >
          {items.map((item, idx) => {
            const active = idx === clampedActiveIndex;
            return (
              <li key={`${item.kind}-${item.label}`} role="option" aria-selected={active}>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => handleSelectItem(item)}
                  className={`flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs transition ${
                    active
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                      : 'text-[var(--fg)] hover:bg-[var(--surface-hover)]'
                  }`}
                >
                  {item.kind === 'create' && <Plus className="h-3.5 w-3.5 shrink-0" />}
                  <span className="truncate">
                    {item.kind === 'create' ? createLabel(item.label) : item.label}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
