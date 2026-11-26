'use client';
import { useCallback, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction, type FormEvent } from 'react';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/components/auth-provider';
import { readUiSession, removeUiSession, uiSessionKey, writeUiSession } from './session-storage';

export function useSessionState<T>(name: string, initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>, () => void] {
  const { user } = useAuth();
  const route = usePathname();
  const key = uiSessionKey(user?.id ?? 'anonymous', user?.role ?? '', user?.locationId ?? '', route, name);
  const [fallback] = useState(initial);
  const [entry, setEntry] = useState(() => ({ key, value: readUiSession(key, fallback) }));
  // Keys change only when route/form scope changes; never render another account's draft.
  const current = entry.key === key ? entry.value : readUiSession(key, fallback);
  const currentRef = useRef({ key, value: current });
  useLayoutEffect(() => { currentRef.current = { key, value: current }; }, [key, current]);
  const setValue = useCallback<Dispatch<SetStateAction<T>>>((action) => {
    const previous = currentRef.current.key === key ? currentRef.current.value : readUiSession(key, fallback);
    const value = typeof action === 'function' ? (action as (v: T) => T)(previous) : action;
    currentRef.current = { key, value };
    writeUiSession(key, value);
    setEntry({ key, value });
  }, [key, fallback]);
  const clear = useCallback(() => removeUiSession(key), [key]);
  return [current, setValue, clear];
}

// Only explicitly listed ordinary text/number/select fields are retained. No passwords,
// files, confirmation flags, activation/deactivation controls or submit actions.
export function useFormDraft(name: string, fields: string[]) {
  const [values, setValues, clear] = useSessionState<Record<string, string>>(name, {});
  const fieldKey = fields.join('|');
  const restoreForm = useCallback((form: HTMLFormElement | null) => {
    if (!form) return;
    for (const field of fieldKey.split('|')) {
      const element = form.elements.namedItem(field);
      const value = values[field];
      if (typeof value === 'string' && (element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement)
        && !['password', 'file', 'checkbox', 'radio', 'hidden'].includes(element.type) && element.value !== value) element.value = value;
    }
  }, [fieldKey, values]);
  const onChange = (event: FormEvent<HTMLFormElement>) => {
    const form = new FormData(event.currentTarget);
    const safe: Record<string, string> = {};
    for (const field of fields) {
      const element = event.currentTarget.elements.namedItem(field);
      if (element instanceof HTMLInputElement && ['password', 'file', 'checkbox', 'radio', 'hidden'].includes(element.type)) continue;
      const value = form.get(field);
      if (typeof value === 'string') safe[field] = value;
    }
    setValues(safe);
  };
  return { restoreForm, onChange, clear, values };
}
