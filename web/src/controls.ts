import type { Signal } from "@preact/signals";
import type { ScenarioDefaults } from "./messages";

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
