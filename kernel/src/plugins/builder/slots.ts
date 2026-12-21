/** Clear only the edited slot. Preserve indentation and newlines in real code. */
export function editSlot(slots: Record<string, string>, key: string, source: string): Record<string, string> {
  const next = { ...slots };
  if (source.trim()) next[key] = source;
  else delete next[key];
  return next;
}

export function filledSlots(slots: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.entries(slots).filter(([, source]) => typeof source === 'string' && source.trim() !== ''));
}

/** Older drafts can contain blank values in either layer. */
export function mergeSlots(
  defaults: Readonly<Record<string, string>>,
  overrides: Readonly<Record<string, string>>,
): Record<string, string> {
  return { ...filledSlots(defaults), ...filledSlots(overrides) };
}
