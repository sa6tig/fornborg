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
    <>
      <header>
        <h1>fornborg</h1>
        <nav>
          {Object.entries(ROUTES).map(([path, r]) => (
            <a key={path} href={`#${path}`} aria-current={path === route.value ? "page" : undefined}>
              {r.title}
            </a>
          ))}
        </nav>
      </header>
      <main>
        <View />
      </main>
    </>
  );
}
