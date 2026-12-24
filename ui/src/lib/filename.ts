export const UNNAMED = 'Unnamed file';

/** Controls, line separators, direction marks and invisible characters, and the two slashes that
 *  decoding can bring back. They could make a name look like another one. */
const HIDDEN = /[\0-\x1f\x7f-\x9f\u2028\u2029\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\u200B\u2060\uFEFF/\\]/g;

function decode(text: string): string {
  if (/%(?![0-9a-f]{2})/i.test(text)) return text;
  try {
    return decodeURIComponent(text);
  } catch {
    // Not UTF-8. The text stays as it is.
    return text;
  }
}

/**
 * What a person reads as the name of a file. The one algorithm of the REST contract §6.3, for every
 * place that shows a name. For display only: put it on the page as text, never use it as HTML, as a
 * path or in a header, and never compare it.
 */
export function displayName(uri: string): string {
  let rest = uri.split(/[?#]/, 1)[0] ?? '';
  const scheme = /^([a-z][a-z0-9+.-]+):/i.exec(rest)?.[1];
  if (scheme !== undefined) {
    if (scheme.toLowerCase() === 'data') return UNNAMED;
    rest = rest.slice(scheme.length + 1);
    // The host can carry a user and a password.
    if (rest.startsWith('//')) rest = /^\/\/[^/]*(.*)$/s.exec(rest)?.[1] ?? '';
  }
  const bare = scheme !== undefined && !/[/\\]/.test(rest);
  const last = rest.replace(/[/\\]+$/, '').split(bare ? ':' : /[/\\]/).at(-1) ?? '';
  const name = decode(last).replace(HIDDEN, '\uFFFD').trim();
  if (name === '' || name === '.' || name === '..') return UNNAMED;
  const characters = [...name];
  return characters.length > 120 ? `${characters.slice(0, 80).join('')}…${characters.slice(-39).join('')}` : name;
}
