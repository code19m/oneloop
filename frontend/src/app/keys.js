// @ts-check

/**
 * What someone works the app with: a finger, or keys, whose shortcuts are
 * Command with a letter on Apple devices and Ctrl with it elsewhere.
 */

/** Whether a finger is what this device is made for, as a phone or a tablet. */
export const onTouch = () => matchMedia('(hover: none) and (pointer: coarse)').matches;

export const onApple = /Mac|iPhone|iPad|iPod/i.test(/** @type {any} */ (navigator).userAgentData?.platform || navigator.platform || '');

/**
 * Whether `event` is Ctrl or Command with `letter` and no other modifier. On a
 * layout without Latin letters, the key in the letter's place counts too; on
 * others that place can hold another letter, such as the Y of a German
 * keyboard, so only the letter counts.
 * @param {KeyboardEvent} event @param {string} letter a lowercase Latin letter
 */
export function commandKey(event, letter) {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return false;
  const key = String(event.key).toLowerCase();
  return key === letter || !/^[a-z]$/.test(key) && event.code === `Key${letter.toUpperCase()}`;
}

/**
 * How a shortcut with `letter` is shown, named in `aria-keyshortcuts` and said.
 * @param {string} letter an uppercase Latin letter
 */
export const shortcut = (letter) => onApple
  ? { label: `⌘${letter}`, aria: `Meta+${letter}`, spoken: `Command+${letter}` }
  : { label: `Ctrl+${letter}`, aria: `Control+${letter}`, spoken: `Control+${letter}` };
