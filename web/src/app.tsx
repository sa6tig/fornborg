import type { ComponentType } from "preact";
import { route, startRouter } from "./router";
import { Demo } from "./views/demo";

const ROUTES: Record<string, { title: string; view: ComponentType }> = {
  "/demo": { title: "Demo", view: Demo },
};
startRouter(Object.keys(ROUTES), "/demo");

export function App() {
  const page = ROUTES[route.value];
  // No page only before the first redirect has landed.
  if (!page) return null;
  const View = page.view;
  return (
    <div class="shell">
      <nav class="rail" aria-label="Views">
        <div class="wordmark">
          <b>fornborg</b>
          <span>vardeFM in the browser</span>
        </div>
        {Object.entries(ROUTES).map(([path, r]) => (
          <a key={path} href={`#${path}`} aria-current={path === route.value ? "page" : undefined}>
            {r.title}
          </a>
        ))}
      </nav>
      <main class="view">
        <h1>{page.title}</h1>
        <View />
      </main>
    </div>
  );
}
