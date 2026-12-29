import type { ComponentType } from "preact";
import { COPYRIGHT, LINKS } from "./links";
import { route, startRouter } from "./router";
import { About } from "./views/about";
import { Faq } from "./views/faq";
import { Monitor } from "./views/monitor";
import { NetSim } from "./views/netsim";
import { Ofdm } from "./views/ofdm";
import { Sensitivity } from "./views/sensitivity";

const ROUTES: Record<string, { title: string; view: ComponentType }> = {
  "/netsim": { title: "Net Simulator", view: NetSim },
  "/ofdm": { title: "OFDM burst", view: Ofdm },
  "/monitor": { title: "Monitor", view: Monitor },
  "/sensitivity": { title: "Sensitivity", view: Sensitivity },
  "/faq": { title: "FAQ", view: Faq },
  "/about": { title: "About", view: About },
};
startRouter(Object.keys(ROUTES), "/netsim");

export function App() {
  const page = ROUTES[route.value];
  // No page only before the first redirect has landed.
  if (!page) return null;
  const View = page.view;
  return (
    <div class="shell">
      <aside class="rail">
        <div class="wordmark">
          <b>fornborg</b>
          <span>vardeFM in the browser</span>
        </div>
        <nav class="views" aria-label="Views">
          {Object.entries(ROUTES).map(([path, r]) => (
            <a
              key={path}
              href={`#${path}`}
              aria-current={path === route.value ? "page" : undefined}
            >
              {r.title}
            </a>
          ))}
        </nav>
        <footer class="credits">
          <span>{COPYRIGHT}</span>
          <span>
            Built on{" "}
            <a href={LINKS.vardeFM} target="_blank" rel="noreferrer">
              vardeFM
            </a>{" "}
            by LB1DK
          </span>
          <a href={LINKS.fornborg} target="_blank" rel="noreferrer">
            fornborg on GitHub
          </a>
        </footer>
      </aside>
      <main class="view">
        <h1>{page.title}</h1>
        <View />
      </main>
    </div>
  );
}
