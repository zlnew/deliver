export interface Repo {
  /** Titles of the tests by file, in the old UI and in this one. */
  old: Record<string, string[]>;
  now: Record<string, string[]>;
  rust: Record<string, string[]>;
  pictures: string[];
  text: string;
}
export function oldTests(name: string, source: string): string[];
export function readRepo(): Repo;
export function problems(repo: Repo): string[];
