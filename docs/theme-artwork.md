# Promi theme artwork

The following public-domain images come from the Art Institute of Chicago’s open collection. Promi bundles WebP copies locally and uses CSS to adapt their appearance to the selected color mode.

- **Water Lilies** — Claude Monet, 1906. Mr. and Mrs. Martin A. Ryerson Collection, 1933.1157. [Museum record](https://www.artic.edu/artworks/16568/water-lilies) · [Source image](https://www.artic.edu/iiif/2/3c27b499-af56-f0d5-93b5-a7f2f1ad5813/full/1686,/0/default.jpg).
- **Great Wave** — Katsushika Hokusai, *Under the Wave off Kanagawa*, 1830/33. Clarence Buckingham Collection, 1925.3245. [Museum record](https://www.artic.edu/artworks/24645) · [Source image](https://www.artic.edu/iiif/2/b3974542-b9b4-7568-fc4b-966738f61d78/full/1686,/0/default.jpg).

Aurora is a CSS gradient. Valley uses Promi’s existing pixel landscape.

## Additional scenes

Afterglow uses layered CSS gradients. The following photographs are bundled locally as WebP under the [Unsplash License](https://unsplash.com/license).

- **Night City** — [Ray Zhuang, Tokyo](https://unsplash.com/photos/people-walking-on-street-during-night-time-pAKCx4y2H6Q)
- **Stillwater** — [Rasmus Gundorff Sæderup, A sailboat on the water](https://unsplash.com/photos/a-sailboat-on-the-water-qK09KtYuJn8)

### Canopy

Paul Cézanne, [*House of Père Lacroix*](https://www.nga.gov/artworks/46577-house-pere-lacroix), 1873. National Gallery of Art, Washington, Ailsa Mellon Bruce Collection, 1963.10.102. Promi bundles a WebP copy of the [source image](https://api.nga.gov/iiif/f787246b-badc-4a5a-90b9-16b727c7fea1/full/1600,/0/default.jpg), which the museum identifies as public domain under its [Open Access policy](https://www.nga.gov/artworks/free-images-and-open-access).

### Rainfall

Rainfall uses six original, locally generated [WebP layers](../apps/desktop/src/renderer/rainfall/): a morning and dusk skyline, glass, fine rain, drifting droplets and foreground beads. The theme picker and default sign-in background use still artwork. The workspace reduces the rain behind text and stops motion when reduced motion is requested.

### Midnight Reef

Midnight Reef uses six original, procedurally rendered [WebP layers](../apps/desktop/src/renderer/midnight-reef/): water, a coral ledge, light rays, plankton, a shoal and a 64-frame manta ray. The picker and default sign-in background show a still scene. The workspace keeps the water dark on the welcome screen and uses a light or dark veil behind conversations. Reduced motion freezes the scene.

## Styling a theme

The [renderer](../apps/desktop/src/renderer/workspace-theme.css) derives borders, selection colors and translucent fills from CSS variables. Built-in scenes register their name and optional local image in [the catalog](../apps/desktop/src/renderer/workspace-theme.ts). Keep light and dark values together with `light-dark()`.

For a plugin, declare the existing `extensions["com.promi"].stylesheet` in its manifest. Select the theme in **Settings → Appearance**. Promi applies one plugin stylesheet per device after sign-in. The plugin stays enabled when another theme is selected. To stop any other features it provides, disable the plugin from its details page. Recovery with `?noPluginStyles=1` still works.

A plugin can use a single unlayered rule like this one.

```css
:root {
  --bg: light-dark(#e6f4fa, #092337);
  --bg-raised: light-dark(#f5fdff, #112f42);
  --accent: light-dark(#176b92, #94dcff);
  --surface-opacity: 78%;
  --surface-blur: 16px;
  --radius-panel: 18px;
  --radius-composer: 20px;
  --font-display: Georgia, serif;
  --scene-art: linear-gradient(145deg, var(--bg), color-mix(in srgb, var(--bg), var(--accent) 20%));
}
```

Override `--sidebar-fill`, `--composer-fill` or `--settings-fill` to customize a single surface. Keep `--bg-raised` opaque for menus and dialogs. Check body text and focus rings in both modes, and offer a static background under `prefers-reduced-motion: reduce`.
