import { ApiError } from '../lib/api.ts';
import type { EventOptions } from '../lib/api.ts';
import type { DeliverEvent, Project } from '../lib/types.ts';
import type { Scenario } from './controls.svelte.ts';

export const missing = (what: string): ApiError => new ApiError('NOT_FOUND', `${what} was not found.`, 404);

interface MockProject extends Omit<Project, 'stats'> {
  events: DeliverEvent[];
}

/** The simulated server's data. It has projects and their events. Nothing is in the projects yet. */
export class Store {
  readonly projects: MockProject[] = [];
  readonly #listeners = new Set<(event: DeliverEvent) => void>();
  #count = 0;

  constructor(scenario: Scenario) {
    if (scenario === 'empty-db') return;
    this.#add('billing', 'Payments');
    this.#add('editorial', 'Publishing');
  }
  #add(slug: string, name: string): void {
    this.projects.push({ slug, name, description: null, archived_at: null, created_at: new Date().toISOString(), events: [] });
    this.happen(slug, 'project.created', slug);
  }
  project(slug: string): MockProject {
    const found = this.projects.find((p) => p.slug === slug);
    if (!found) throw missing(`Project ${slug}`);
    return found;
  }
  view({ events: _events, ...project }: MockProject): Project {
    return { ...project, stats: { by_state: {}, open_attention: 0, latest_grants: [], draft_specs: 0 } };
  }

  subscribe(fn: (event: DeliverEvent) => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }
  /** Something happened in a project: it is written down and told to every open stream. */
  happen(slug: string, type: string, entity_key: string): DeliverEvent {
    this.#count += 1;
    const event: DeliverEvent = {
      event_id: `EVT-${String(this.#count).padStart(6, '0')}`, project: slug, type, entity_key, actor: 'agent', source: 'cli', payload: {}, created_at: new Date().toISOString(),
    };
    this.project(slug).events.push(event);
    this.#listeners.forEach((fn) => fn(event));
    return event;
  }
  rename(slug: string, name: string): void {
    this.project(slug).name = name;
    this.happen(slug, 'project.updated', slug);
  }
  events(slug: string, { order = 'asc' }: EventOptions = {}): DeliverEvent[] {
    const { events } = this.project(slug);
    return order === 'desc' ? events.toReversed() : events;
  }
}
