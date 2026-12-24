import type { EndpointSettings, EngineChoice } from '@/lib/settings/engine-settings';
import { getEndpointSettings, getEngineChoice } from '@/lib/settings/use-engine-settings';
import { deviceProvider } from './device';
import { endpointProvider } from './endpoint';
import { serverProvider } from './server';
import {
  ENGINE_IDS,
  ENGINE_TASKS,
  type EngineId,
  type EngineProvider,
  type Engines,
  type EngineTask,
} from './types';

/** Every engine, by id. A new engine is one entry here. */
const PROVIDERS: Record<EngineId, EngineProvider> = {
  server: serverProvider,
  endpoint: endpointProvider,
  device: deviceProvider,
};

export const ENGINE_LABELS = Object.fromEntries(
  ENGINE_IDS.map((id) => [id, PROVIDERS[id].label]),
) as Record<EngineId, string>;

/** What the user picks per task. On-device is one switch for all of them instead. */
export const TASK_ENGINES = ['server', 'endpoint'] as const satisfies readonly EngineId[];

/** The engines for a given choice of engine per task (endpoints default to the saved ones). */
export function buildEngines(
  choice: EngineChoice,
  endpoints: EndpointSettings = getEndpointSettings(),
): Engines {
  return {
    speech: PROVIDERS[choice.speech].speech(endpoints),
    translate: PROVIDERS[choice.translate].translate(endpoints),
    summary: PROVIDERS[choice.summary].summary(endpoints),
  };
}

/** The engines currently chosen in settings. Read per job, so a change applies to the next line. */
export function getEngines(): Engines {
  return buildEngines(getEngineChoice(), getEndpointSettings());
}

/** The engine for one task, as currently chosen. */
export function getEngine<T extends EngineTask>(task: T): Engines[T] {
  return getEngines()[task];
}

/** Whether any chosen engine needs the network (drives the offline notice). */
export function needsNetwork(
  choice: EngineChoice,
  endpoints: EndpointSettings = getEndpointSettings(),
): boolean {
  const engines = buildEngines(choice, endpoints);
  return ENGINE_TASKS.some((task) => engines[task].needsNetwork);
}
