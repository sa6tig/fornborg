import { useEffect, useRef } from "preact/hooks";
import type { JsEvent, Stations } from "../messages";
import { draw, height } from "./timeline-draw";

/// The burst timeline of a session. `now`: simulated time, seconds.
export function Timeline({
  events,
  now,
  stations,
}: {
  events: JsEvent[];
  now: number;
  stations: Stations;
}) {
  const svg = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (svg.current) draw(svg.current, events, now, stations);
  }, [events, now, stations]);
  return (
    <svg
      ref={svg}
      class="timeline"
      width="100%"
      height={height(stations.order.length)}
      font-size="12"
    />
  );
}
