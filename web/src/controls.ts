import type { Signal } from "@preact/signals";
import type { ScenarioDefaults, SessionConfig } from "./messages";

/// The session settings a scenario sets, one signal each. The page's controls show
/// and change those that have a control.
export type Controls = { [K in keyof ScenarioDefaults]: Signal<ScenarioDefaults[K]> };

/// Sets every control to the scenario's default, over whatever it held.
export function loadDefaults(c: Controls, d: ScenarioDefaults) {
  c.mode.value = d.mode;
  c.seed.value = d.seed;
  c.cnrDb.value = d.cnrDb;
  c.fading.value = d.fading;
  c.detector.value = d.detector;
}

/// The config that opens a session of `scenario` with what the controls hold.
export function toConfig(
  c: Controls,
  scenario: string,
  speed: number,
  sound: boolean,
): SessionConfig {
  return {
    scenario,
    mode: c.mode.value,
    seed: c.seed.value,
    speed,
    cnrDb: c.cnrDb.value,
    fading: c.fading.value,
    detector: c.detector.value,
    sound,
  };
}
