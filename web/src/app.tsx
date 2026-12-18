import type { ComponentType } from "preact";
import { route } from "./router";
import { Demo } from "./views/demo";

const ROUTES: Record<string, { title: string; view: ComponentType }> = {
  "/demo": { title: "Demo", view: Demo },
};
const HOME = "/demo";

export function App() {
  const page = ROUTES[route.value];
  if (!page) {
    // replace, so an unknown address does not leave a step in the history.
    location.replace(`#${HOME}`);
    return null;
  }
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
