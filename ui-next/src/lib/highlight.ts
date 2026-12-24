import { linesOf } from './preview.ts';

/** A small tokenizer for the exact-text viewer. It only colours: joined, the parts are the text. */
export type Paint = 'key' | 'string' | 'number' | 'word' | 'mark' | 'plain';
export interface Token {
  text: string;
  paint: Paint;
}
export type Language = 'json' | 'code' | 'text' | 'plain';

/** Strings (a colon after one makes it a key), numbers, true/false/null, punctuation, the rest. */
const JSON_PART = /("(?:\\.|[^"\\])*")(?=(\s*:)?)|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|([{}[\],:]+)|(\s+|.)/gu;

function json(line: string): Token[] {
  return [...line.matchAll(JSON_PART)].map(([text, string, colon, number, word, mark]): Token => ({
    text, paint: string ? (colon ? 'key' : 'string') : number ? 'number' : word ? 'word' : mark ? 'mark' : 'plain',
  }));
}
/** Headings, list dashes and quoted text of a report or a command. */
function prose(line: string): Token[] {
  if (/^#+ /.test(line)) return [{ text: line, paint: 'key' }];
  const [, dash = '', rest = ''] = /^(\s*- )?(.*)$/s.exec(line) ?? [];
  const parts = rest.split(/("[^"]*")/).filter(Boolean).map((text): Token => ({ text, paint: text.startsWith('"') ? 'string' : 'plain' }));
  return dash ? [{ text: dash, paint: 'mark' }, ...parts] : parts;
}
/** Any program text, roughly: notes, quoted text, numbers, common words, punctuation. */
const CODE_PART = /(\/\/.*|\/\*.*|^\s*(?:\*|#).*)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\b(\d+(?:\.\d+)?)\b|\b(const|let|var|function|fn|def|return|if|else|for|while|match|class|interface|struct|enum|type|import|from|export|pub|use|async|await|new|true|false|null|undefined|None|True|False)\b|([{}[\]().,:;=<>+*/!&|?-]+)|([\w$]+|\s+|.)/gu;
function code(line: string): Token[] {
  return [...line.matchAll(CODE_PART)].map(([text, note, string, number, word, mark]): Token => ({
    text, paint: note || mark ? 'mark' : string ? 'string' : number ? 'number' : word ? 'word' : 'plain',
  }));
}
const PAINTERS: Record<Language, (line: string) => Token[]> = { json, code, text: prose, plain: (text) => [{ text, paint: 'plain' }] };
/** JSON.stringify never puts a raw line break inside a string, so each line stands alone. */
export const tokenize = (text: string, language: Language): Token[][] => linesOf(text).map(PAINTERS[language]);
