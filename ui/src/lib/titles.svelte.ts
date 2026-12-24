import type { Titles } from './facts.ts';
import { useQuery } from './query.svelte.ts';
import { specsQuery, tasksQuery } from './resources.ts';

/** Names of tasks and specs by number, so a screen can always say the name first. */
export function useTitles(slug: () => string): { readonly current: Titles } {
  const tasks = useQuery(() => tasksQuery(slug()));
  const specs = useQuery(() => specsQuery(slug()));
  const all = $derived(new Map([
    ...(tasks.current?.data ?? []).map((t): [string, string] => [t.task_key, t.title]),
    ...(specs.current?.data ?? []).map((s): [string, string] => [s.spec_key, s.title]),
  ]));
  return { get current() { return all; } };
}
