import { signal } from "@preact/signals";

/// The hash route without its leading `#`, such as `/netsim`. Holds only known
/// paths; empty until the router has started.
export const route = signal("");

/// Follows the hash. An unknown hash is replaced with `home` before `route`
/// changes, so the current view stays mounted through the redirect.
export function startRouter(paths: string[], home: string) {
  const sync = () => {
    const path = location.hash.slice(1);
    if (paths.includes(path)) route.value = path;
    // replace, so an unknown address does not leave a step in the history.
    // It fires hashchange, which syncs again.
    else location.replace(`#${home}`);
  };
  addEventListener("hashchange", sync);
  sync();
}
