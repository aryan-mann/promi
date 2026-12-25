/// <reference types="vite/client" />
import { geoEqualEarth, geoPath } from "d3-geo";
import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { feature } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import atlas from "world-atlas/countries-110m.json";

import css from "./maps.css?inline";

type Marker = { id: string; label: string; lat: number; lon: number };
type Selection = (Marker & { kind: "marker" }) | {
  kind: "country"; id: string | undefined; label: string; value: number | undefined;
};
type MapProps = {
  markers?: readonly Marker[];
  countryValues?: Readonly<Record<string, number>>;
  onSelect?: (selection: Selection | null) => void;
  "aria-label"?: string;
  className?: string;
};

// Decode the pinned, local atlas once, not on every drag or app render.
type Atlas = Topology<{ countries: GeometryCollection<{ name: string }> }>;
function checkAtlas(data: typeof atlas): asserts data is typeof atlas & Atlas {
  const countries = data.objects.countries;
  if (data.type !== "Topology" || countries.type !== "GeometryCollection" ||
      !countries.geometries.every(item => (item.type === "Polygon" || item.type === "MultiPolygon") &&
        Array.isArray(item.arcs) && typeof item.properties.name === "string")) {
    throw new Error("Invalid world atlas");
  }
}

const width = 1000;
const height = 520;
const projection = geoEqualEarth().fitExtent([[20, 20], [width - 20, height - 20]], { type: "Sphere" });
const path = geoPath(projection);
checkAtlas(atlas);
const world: Atlas = atlas;
const countries = feature(world, world.objects.countries).features.map(country => {
  const label = country.properties.name;
  const id = country.id == null ? undefined : String(country.id);
  const [x, y] = path.centroid(country);
  return { key: `country:${id ?? label}`, label, id, x, y, d: path(country) ?? "" };
}).sort((a, b) => a.label.localeCompare(b.label));

function shadeCountries(values: MapProps["countryValues"]) {
  const regions = countries.map(({ key, id, label, x, y, d }) => {
    const raw = id && values ? values[id] ?? values[Number(id)] : undefined;
    const value = typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
    const selection: Selection = { kind: "country", id, label, value };
    return { key, x, y, d, selection, title: value === undefined ? label : `${label}: ${value}` };
  });
  const numbers = regions.flatMap(({ selection }) => selection.value === undefined ? [] : [selection.value]);
  const min = Math.min(...numbers);
  const max = Math.max(...numbers);
  const shapes = regions.map(region => {
    const value = region.selection.value;
    if (value === undefined) return { ...region, fill: "var(--border)" };
    // Halve extreme endpoints if subtraction would overflow the finite range.
    const divisor = Number.isFinite(max - min) ? 1 : 2;
    const ratio = max === min ? 1 : (value / divisor - min / divisor) / (max / divisor - min / divisor);
    return { ...region, fill: `color-mix(in srgb, var(--accent) ${32 + 68 * ratio}%, var(--bg-raised))` };
  });
  return { shapes, min, max };
}

function projectMarkers(markers: readonly Marker[]) {
  const seen = new Set<string>();
  return markers.flatMap(marker => {
    if (!marker || typeof marker.id !== "string" || !marker.id || seen.has(marker.id) ||
        typeof marker.label !== "string" || !marker.label.trim() ||
        !Number.isFinite(marker.lat) || Math.abs(marker.lat) > 90 ||
        !Number.isFinite(marker.lon) || Math.abs(marker.lon) > 180) return [];
    const { id, label, lat, lon } = marker;
    const point = projection([lon, lat]);
    if (!point) return [];
    seen.add(id);
    const selection: Selection = { kind: "marker", id, label, lat, lon };
    return [{ key: `marker:${id}`, x: point[0], y: point[1], title: label, selection }];
  });
}

function viewport(zoom: number, x: number, y: number) {
  const w = width / zoom, h = height / zoom;
  return { zoom, w, h, left: Math.max(0, Math.min(width - w, x - w / 2)), top: Math.max(0, Math.min(height - h, y - h / 2)) };
}
const initial = viewport(1, 0, 0);
const maxZoom = 8;
type Place = { key: string; x: number; y: number; selection: Selection };

const noMarkers: readonly Marker[] = [];

export function WorldMap({ markers = noMarkers, countryValues, onSelect, "aria-label": label = "World map", className }: MapProps) {
  const { shapes, min, max } = useMemo(() => shadeCountries(countryValues), [countryValues]);
  const points = useMemo(() => projectMarkers(markers), [markers]);
  const [key, setKey] = useState("");
  const selected = points.find(p => p.key === key) ?? shapes.find(p => p.key === key);
  const [view, setView] = useState(initial);
  const { zoom, w, h, left, top } = view;
  const drag = useRef<{ pointer: number; x: number; y: number; view: typeof initial } | null>(null);
  const moved = useRef(false);

  function select(place?: Place) {
    setKey(place?.key ?? "");
    onSelect?.(place?.selection ?? null);
  }

  function changeZoom(next: number) {
    const scale = Math.min(maxZoom, Math.max(1, next));
    const target = next > zoom && selected;
    setView(viewport(scale, target ? target.x : left + w / 2, target ? target.y : top + h / 2));
  }

  function navigate(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const x = left + w / 2, y = top + h / 2;
    switch (event.key) {
      case "+": case "=": changeZoom(zoom * 2); break;
      case "-": changeZoom(zoom / 2); break;
      case "Home": setView(initial); break;
      case "ArrowRight": setView(viewport(zoom, x + w / 5, y)); break;
      case "ArrowLeft": setView(viewport(zoom, x - w / 5, y)); break;
      case "ArrowDown": setView(viewport(zoom, x, y + h / 5)); break;
      case "ArrowUp": setView(viewport(zoom, x, y - h / 5)); break;
      default: return;
    }
    event.preventDefault();
  }

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0) return;
    moved.current = false;
    if (zoom === 1) return;
    drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, view };
    // Keep clicks on the original shape while capturing drags outside the viewport.
    if (event.target instanceof Element) event.target.setPointerCapture(event.pointerId);
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointer === event.pointerId) drag.current = null;
  }

  function pan(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start || start.pointer !== event.pointerId) return;
    const dx = start.x - event.clientX, dy = start.y - event.clientY;
    if (!moved.current && Math.hypot(dx, dy) < 4) return;
    moved.current = true;
    const box = event.currentTarget.getBoundingClientRect();
    if (!box.width || !box.height) return;
    setView(viewport(zoom, start.view.left + w * (0.5 + dx / box.width), start.view.top + h * (0.5 + dy / box.height)));
  }

  return (
    <div data-ui="world-map" role="group" aria-label={label} className={className}>
      <style href="promi-app-maps" precedence="app">{css}</style>
      <div className="map-controls">
        <select data-ui="field" aria-label="Select location" value={selected?.key ?? ""} onChange={event => {
          const place = [...points, ...shapes].find(p => p.key === event.currentTarget.value);
          if (place) setView(viewport(zoom, place.x, place.y));
          select(place);
        }}>
          <option value="">Select location</option>
          {points.length > 0 && <optgroup label="Markers">
            {points.map(p => <option key={p.key} value={p.key}>{p.title}</option>)}
          </optgroup>}
          <optgroup label="Countries">
            {shapes.map(p => <option key={p.key} value={p.key}>{p.title}</option>)}
          </optgroup>
        </select>
        <div className="map-zoom">
          <button type="button" data-ui="button" aria-label="Zoom out" disabled={zoom === 1} onClick={() => changeZoom(zoom / 2)}>−</button>
          <button type="button" data-ui="button" aria-label="Reset view" title="Reset view" disabled={zoom === 1} onClick={() => setView(initial)}>{zoom}×</button>
          <button type="button" data-ui="button" aria-label="Zoom in" disabled={zoom === maxZoom} onClick={() => changeZoom(zoom * 2)}>+</button>
        </div>
      </div>
      <div className="map-view" data-zoomed={zoom > 1 || undefined} role="group" tabIndex={0}
        aria-label="Map view. Use plus or minus to zoom, arrow keys to pan and Home to reset."
        onKeyDown={navigate} onPointerDown={startDrag} onPointerMove={pan}
        onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}
        onClickCapture={event => { if (moved.current) event.stopPropagation(); }}>
        <svg aria-hidden="true" viewBox={`${left} ${top} ${w} ${h}`}>
          {shapes.map(place => (
            <path key={place.key} d={place.d} fill={place.fill} vectorEffect="non-scaling-stroke"
              data-selected={key === place.key || undefined} onClick={() => select(place)}>
              <title>{place.title}</title>
            </path>
          ))}
        </svg>
        {points.map(point => {
          const x = (point.x - left) / w, y = (point.y - top) / h;
          return (
            <span key={point.key} className="map-point" aria-hidden="true" title={point.title}
              style={{ left: `${100 * x}%`, top: `${100 * y}%`, visibility: x < 0 || x > 1 || y < 0 || y > 1 ? "hidden" : undefined }}
              data-left={x > 0.5 || undefined}
              data-selected={key === point.key || undefined} onClick={() => select(point)}>
              <span>{point.title}</span>
            </span>
          );
        })}
      </div>
      {min < max && <div className="map-scale">{min}<span />{max}</div>}
    </div>
  );
}
