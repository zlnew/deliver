import { allPages } from './api.ts';
import { client } from './client.ts';
import type { QueryOptions } from './query.svelte.ts';
import type { Project } from './types.ts';

/** Every read the UI does, with its cache key and the tags that make it stale. The key of what belongs to
 *  one project begins with its name and a slash: that is forgotten when the project is left. */
export const projectsQuery = (): QueryOptions<Project[]> => ({
  key: 'projects', tags: ['project'], fetch: (signal) => allPages((o) => client.api.listProjects(o), signal),
});
