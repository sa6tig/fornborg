import { signal } from "@preact/signals";

/// The hash route without its leading `#`, such as `/demo`.
export const route = signal(location.hash.slice(1));

addEventListener("hashchange", () => {
  route.value = location.hash.slice(1);
});
