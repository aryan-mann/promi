import { runInNewContext } from "node:vm";

import { describe, expect, it, vi } from "vitest";

import { compileApp } from "../src/core/apps/compiler.js";

const noComponents = (name: string): never => { throw new Error(`Unexpected component: ${name}`); };

// Exercise only these trusted fixtures, with no Node loader available to the app.
function render(expression: string, libraries: Record<string, unknown> = {}) {
  const modules = new Map<string, unknown>([
    ["react", { version: "fixture" }],
    ["react/jsx-runtime", { jsx: (type: string, props: unknown) => ({ type, props }) }],
    ...Object.entries(libraries),
  ]);
  return runInNewContext(`${expression}(resolve)()`, {
    resolve(id: string) {
      if (!modules.has(id)) throw new Error(`Unknown library: ${id}`);
      return modules.get(id);
    },
  }, { timeout: 1000 });
}

describe("runtime app compiler", () => {
  it("compiles TSX and automatic JSX without executing the app during preparation", () => {
    const expression = compileApp(`
      const version: string = React.version;
      export default function App() { return <p>{version}</p>; }
    `, noComponents);
    expect(render(expression)).toEqual({ type: "p", props: { children: "fixture" } });
    expect(() => compileApp(`throw new Error("not in core"); export default () => null`, noComponents)).not.toThrow();
  });

  it("links default, named, namespace and side-effect imports, re-exports and circular dependencies once", () => {
    const files = new Map([
      ["Barrel", `export { default as View } from '@promi/components/View'; export * from '@promi/components/Label';`],
      ["View", `import React from 'react'; import * as labels from '@promi/components/Label';
        export default () => React.version + labels.label();`],
      ["Label", `import { View } from '@promi/components/Barrel';
        export const label = () => typeof View;`],
      ["Init", `import { track } from '@promi/runtime'; track();`],
    ]);
    const read = vi.fn((name: string) => files.get(name) ?? noComponents(name));
    const expression = compileApp(`
      import '@promi/components/Init';
      import '@promi/components/Init';
      import { View, label } from '@promi/components/Barrel';
      import ViewAgain from '@promi/components/View';
      const App = () => [View === ViewAgain, View(), label()];
      export { App as default };
    `, read);
    const track = vi.fn();
    expect(render(expression, { "@promi/runtime": { track } })).toEqual([true, "fixturefunction", "function"]);
    expect(track).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledTimes(files.size);
  });

  it("allows a re-exported default and resolves only admitted libraries through the frame", () => {
    const ids = ["@promi/ui", "@promi/runtime", "lucide-react", "motion/react", "zod", "recharts", "date-fns"];
    const expression = compileApp(`export { Panel as default } from '@promi/components/app';`, name => {
      expect(name).toBe("app");
      return `${ids.map((id, i) => `import { value as v${i} } from '${id}';`).join("\n")}
        export const Panel = () => [${ids.map((_, i) => `v${i}`).join(",")}];`;
    });
    expect(render(expression, Object.fromEntries(ids.map(value => [value, { value }])))).toEqual(ids);
  });

  it("reports distinct static libraries through component imports and re-exports, excluding types", () => {
    const used: string[] = [];
    compileApp(`
      import type { QueryClient } from '@tanstack/react-query';
      export type * from '@dnd-kit/core';
      type Link = import('d3-geo').GeoPath;
      import { type Column } from '@tanstack/react-table';
      import 'clsx';
      export { default } from '@promi/components/Barrel';
    `, name => {
      if (name === "Barrel") return `export { default } from '@promi/components/Panel'; export * from 'react-dom'`;
      if (name === "Panel") return `
        import 'clsx';
        import { Markdown as Copy, type WorldMap } from '@promi/ui';
        export { DataTable as Table, type SortableList } from '@promi/ui';
        export default Copy;
      `;
      return noComponents(name);
    }, id => used.push(id));
    expect(used.sort()).toEqual(["clsx", "react-dom", "@promi/ui", "@promi/ui/markdown", "@promi/ui/table"].sort());
  });

  it.each([
    `import * as UI from '@promi/ui'`, `import UI from '@promi/ui'`, `export * from '@promi/ui'`,
    `export * as UI from '@promi/ui'`, `import { default as UI } from '@promi/ui'`,
  ])("includes all UI features for %s", statement => {
    const used: string[] = [];
    compileApp(`${statement}; export default () => null`, noComponents, id => used.push(id));
    expect(used.sort()).toEqual(["@promi/ui", "@promi/ui/maps", "@promi/ui/markdown", "@promi/ui/sortable", "@promi/ui/table"]);
  });

  it("keeps base UI imports small and excludes type-only features", () => {
    const used: string[] = [];
    const expression = compileApp(`
      import '@promi/ui';
      import type * as UI from '@promi/ui';
      import { Button, type Markdown } from '@promi/ui';
      export default () => <Button />;
    `, noComponents, id => used.push(id));
    expect(used).toEqual(["@promi/ui"]);
    expect(expression).not.toContain("@promi/ui/");
    expect(render(expression, { "@promi/ui": { Button: "button" } })).toEqual({ type: "button", props: {} });
  });

  it("selects optional features by the original export name, not the alias", () => {
    const used: string[] = [];
    compileApp(`
      import '@promi/ui';
      import { WorldMap as DataTable, Button as Markdown } from '@promi/ui';
      export { SortableList as Items } from '@promi/ui';
      export default DataTable;
    `, noComponents, id => used.push(id));
    expect(used.sort()).toEqual(["@promi/ui", "@promi/ui/maps", "@promi/ui/sortable"]);
  });

  it("links the optional library entry points and reports no partial graph on error", () => {
    const ids = ["react-dom", "clsx", "@tanstack/react-table", "@tanstack/react-query", "@tanstack/react-virtual",
      "@dnd-kit/core", "@dnd-kit/sortable", "@dnd-kit/utilities", "d3-geo", "topojson-client",
      "@promi/ui/markdown", "@promi/ui/maps", "@promi/ui/table", "@promi/ui/sortable"];
    const used: string[] = [];
    const source = ids.map(id => `import '${id}';`).join("\n");
    const expression = compileApp(`${source} export default () => 1`, noComponents, id => used.push(id));
    expect(used).toEqual(ids);
    expect(render(expression, Object.fromEntries(ids.map(id => [id, {}])))).toBe(1);
    const report = vi.fn();
    expect(() => compileApp(`import 'clsx'; export * from '@promi/components/Bad'; export default () => 0`,
      () => `import 'react-dom/client'`, report)).toThrow(/Unsupported module/u);
    expect(report).not.toHaveBeenCalled();
  });

  it.each([
    `import 'node:fs'`, `import type { T } from './x'`, `import X from 'react/dom'`,
    `export * from 'https://example.org/x'`, `export { value } from 'other'`, `type T = import('fs').T`,
    `import '@promi/components/../x'`, `import '@promi/components/A.tsx'`, `import '@promi/components/x/y'`,
    `import '@promi/components/x\\u002fy'`, `import '@promi/components/x\\\\y'`, `import '@promi/components/'`,
  ])("rejects %s before any lookup", statement => {
    const read = vi.fn(noComponents);
    expect(() => compileApp(`import '@promi/components/Good';\n${statement}; export default () => null`, read))
      .toThrow(/app\.tsx:2:\d+: .*@promi\/components\/Name/u);
    expect(read).not.toHaveBeenCalled();
  });

  it.each([
    ["const x = () => import('react')", /Dynamic import/u],
    ["const x = import.meta.url", /import.meta/u],
    ["import x = require('react')", /CommonJS/u],
    ["const load = require", /CommonJS/u],
    ["await fetch('x')", /top-level await/u],
    ["/** @jsxImportSource other */", /JSX pragmas/u],
  ] as const)("rejects unsupported syntax: %s", (statement, error) => {
    expect(() => compileApp(`${statement}\nexport default () => <div/>`, noComponents)).toThrow(error);
  });

  it.each([
    `// export default fake\nexport function App(){}`, `export default interface App {}`,
    `import type App from 'react'; export default App;`, `export type { A as default } from 'react'`,
    `export default () => 1; export default () => 2;`, `export * from 'react'`,
  ])("requires one runtime default export: %s", source => {
    expect(() => compileApp(source, noComponents)).toThrow(/default export/u);
  });

  it("distinguishes module syntax from property names, comments and strings", () => {
    const expression = compileApp(`
      // import('other')
      const report = { exports: "require('other')" };
      export default () => report.exports;
    `, noComponents);
    expect(render(expression)).toBe("require('other')");
  });

  it("preserves HTML strings without letting them terminate the containing script", () => {
    const html = '<!--<script></ScRiPt>-->';
    const expression = compileApp(`export default () => ${JSON.stringify(html)}`, noComponents);
    expect(expression).not.toMatch(/<\/script|<!--/iu);
    expect(render(expression)).toBe(html);
  });

  it("skips type-only components but checks runtime default imports and re-exports", () => {
    const expression = compileApp(`
      import { type Props } from '@promi/components/Types';
      export type { Other } from '@promi/components/More';
      export default (_: Props) => 1;
    `, noComponents);
    expect(render(expression)).toBe(1);
    const named = () => `export const Chart = () => null`;
    expect(() => compileApp(`export { default } from '@promi/components/Chart'`, named)).toThrow(/Chart has no default export/u);
    expect(() => compileApp(`import Chart from '@promi/components/Chart'; export default Chart`, named)).toThrow(/named import/u);
  });

  it("reports component locations for syntax and policy errors", () => {
    const app = `export { default } from '@promi/components/Chart'`;
    expect(() => compileApp(app, () => `\nexport default () => <p></div>`)).toThrow(/Chart\.tsx:2:\d+: .*closing tag/u);
    expect(() => compileApp(app, () => `\nexport default () => import('react')`)).toThrow(/Chart\.tsx:2:\d+: Dynamic/u);
  });

  it("bounds the entire graph before reading or compiling indefinitely", () => {
    const root = `import '@promi/components/N0'; export default () => 1`;
    let count = 0;
    expect(() => compileApp(root, () => `import '@promi/components/N${++count}'`)).toThrow(/at most 32/u);
    expect(count).toBe(32);
    expect(() => compileApp(root, () => " ".repeat(1_000_000))).toThrow(/characters total/u);
  });
});
