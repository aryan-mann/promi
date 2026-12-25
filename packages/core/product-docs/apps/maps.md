# Offline world maps in JSX apps

Use `WorldMap` from `@promi/ui/maps` (also available from `@promi/ui`). It draws an interactive SVG map from bundled Natural Earth country outlines. No network, tiles, location permission, API key or stylesheet is needed.

```jsx
import { useState } from "react";
import { WorldMap } from "@promi/ui/maps";

export default function App() {
  const [place, setPlace] = useState(null);
  return <>
    <WorldMap aria-label="Visits by country and office locations"
      countryValues={{ "036": 12, "076": 24, "392": 18 }}
      markers={[
        { id: "syd", label: "Sydney", lat: -33.87, lon: 151.21 },
        { id: "rio", label: "Rio", lat: -22.91, lon: -43.17 }
      ]}
      onSelect={setPlace} />
    {place && <p>{place.label}{place.value != null ? ` · ${place.value} visits` : ""}</p>}
  </>;
}
```

All props are optional. The map fills its container’s width and follows the app theme. Use `className` for layout and `aria-label` to describe the data.

- `markers`: give each point a unique nonempty string `id`, a short `label` and coordinates in decimal degrees. `lat` ranges from −90 to 90; `lon` from −180 to 180. South and west are negative. Invalid points and repeated IDs after the first valid point are skipped.
- `countryValues`: map ISO 3166-1 **numeric** codes to finite numbers (`36` or `"036"` for Australia, not `"AU"`). Larger values get more accent color. Zero counts; missing values stay neutral. Unknown codes are ignored. These simplified world-scale boundaries omit some small countries and islands; use markers for specific locations. This is not a street map or geocoder.
- `onSelect`: receives `{ kind: "marker", id, label, lat, lon }`, `{ kind: "country", id, label, value }` or `null` when cleared. A country’s `id` is a three-digit string or `undefined` for an uncoded region. A country without data has `value: undefined`. Selection is local to the app.

Click or tap a shape or point, or use **Select location** to reach small or overlapping targets. Choose the first option to clear. Zoom in on the selection or the center of the map with **+**, then drag to pan. The zoom readout resets the view. With the map focused, use **+** / **−**, the arrow keys and **Home**.
