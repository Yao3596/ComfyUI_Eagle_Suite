/** Move a stable key before or after another key without mutating the source. */
export function moveKey(keys, source, target, after = false) {
  const result = Array.isArray(keys) ? keys.slice() : [];
  if (source === target || !result.includes(source) || !result.includes(target)) return result;
  result.splice(result.indexOf(source), 1);
  const targetIndex = result.indexOf(target);
  result.splice(targetIndex + (after ? 1 : 0), 0, source);
  return result;
}

/** Reorder just the visible keys while hidden categories retain their slots. */
export function moveVisibleKey(allKeys, visibleKeys, source, target, after = false) {
  const all = Array.isArray(allKeys) ? allKeys.slice() : [];
  const knownKeys = new Set(all);
  const visible = Array.isArray(visibleKeys)
    ? visibleKeys.filter((key) => knownKeys.has(key)) : [];
  if (!visible.includes(source) || !visible.includes(target)) return all;
  const moved = moveKey(visible, source, target, after);
  const slots = new Set(visible);
  let cursor = 0;
  return all.map((key) => slots.has(key) ? moved[cursor++] : key);
}

/** Drag the entire row from its grip, with a private payload for in-node sorting. */
export function startRowDrag(event, key) {
  event.stopPropagation();
  const transfer = event.dataTransfer;
  transfer.effectAllowed = "move";
  transfer.setData("application/x-eagle-sort-key", String(key));
  const row = event.currentTarget.parentElement;
  const rect = row.getBoundingClientRect();
  transfer.setDragImage(row, event.clientX - rect.left, event.clientY - rect.top);
}

export function dropAfterMidpoint(event, horizontal = false) {
  const bounds = event.currentTarget.getBoundingClientRect();
  return horizontal
    ? event.clientX >= bounds.left + bounds.width / 2
    : event.clientY >= bounds.top + bounds.height / 2;
}
