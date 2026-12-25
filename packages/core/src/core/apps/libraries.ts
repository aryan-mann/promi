/** Only build-owned IDs can enter the browser graph. No app source or profile paths. */
export const libraryGroups: Readonly<Record<string, readonly string[]>> = {
  base: ["react", "react-dom", "react/jsx-runtime", "@promi/ui", "@promi/runtime", "clsx"],
  icons: ["lucide-react"],
  motion: ["motion/react"],
  validation: ["zod"],
  charts: ["recharts"],
  dates: ["date-fns"],
  query: ["@tanstack/react-query"],
  table: ["@tanstack/react-table", "@tanstack/react-virtual", "@promi/ui/table"],
  drag: ["@dnd-kit/core", "@dnd-kit/sortable", "@dnd-kit/utilities", "@promi/ui/sortable"],
  maps: ["d3-geo", "topojson-client", "@promi/ui/maps"],
  markdown: ["@promi/ui/markdown"],
};
export const runtimeLibraries: readonly string[] = Object.values(libraryGroups).flat();
