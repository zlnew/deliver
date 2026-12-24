export interface Repo {
  /** Titles of the tests by file, in the old UI and in this one. */
  old: Record<string, string[]>;
  now: Record<string, string[]>;
  rust: Record<string, string[]>;
  pictures: string[];
  /** Cards that a row may name: docs/ui-test-mapping.cards. */
  cards: string[];
  text: string;
}
export function oldTests(name: string, source: string): string[];
/** Titles of the tests that run. A name in a comment or in a text is none. */
export function newTests(source: string): string[];
export function rustTests(source: string): string[];
/** `base`: the folder of the repository, or a copy. */
export function readRepo(base?: string): Repo;
export function problems(repo: Repo): string[];
