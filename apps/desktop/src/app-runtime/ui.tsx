import { Switch as Toggle } from "@base-ui/react/switch";
import { Tabs as TabGroup } from "@base-ui/react/tabs";
import { createContext, use, type ComponentProps, type CSSProperties, type ReactNode } from "react";

type Div = ComponentProps<"div">;
type Layout = Div & { gap?: CSSProperties["gap"] };

export function Card(props: Div) {
  return <div data-ui="card" {...props} />;
}

export function Stack({ gap, style, ...props }: Layout) {
  return <div data-ui="stack" style={{ gap, ...style }} {...props} />;
}

export function Row({ gap, style, ...props }: Layout) {
  return <div data-ui="row" style={{ gap, ...style }} {...props} />;
}

export function Grid({ columns, gap, style, ...props }: Layout & { columns?: number }) {
  const gridTemplateColumns = columns ? `repeat(${columns}, minmax(0, 1fr))` : undefined;
  return <div data-ui="grid" style={{ gap, gridTemplateColumns, ...style }} {...props} />;
}

export function Heading({ level = 2, ...props }: ComponentProps<"h2"> & { level?: 1 | 2 | 3 | 4 | 5 | 6 }) {
  const Tag = `h${level}` as const;
  return <Tag data-ui="heading" {...props} />;
}

export function Text({ muted, ...props }: ComponentProps<"span"> & { muted?: boolean }) {
  return <span data-ui="text" data-muted={muted || undefined} {...props} />;
}

export function Badge({ tone = "neutral", ...props }: ComponentProps<"span"> & {
  tone?: "neutral" | "accent" | "success" | "danger";
}) {
  return <span data-ui="badge" data-tone={tone} {...props} />;
}

export function Button({ variant = "primary", ...props }: ComponentProps<"button"> & {
  variant?: "primary" | "secondary" | "ghost";
}) {
  return <button type="button" data-ui="button" data-variant={variant} {...props} />;
}

type Field<T> = { onValueChange?: (value: T) => void };

export function Input({ onChange, onValueChange, ...props }: ComponentProps<"input"> & Field<string>) {
  return <input data-ui="field" {...props} onChange={event => {
    onValueChange?.(event.currentTarget.value);
    onChange?.(event);
  }} />;
}

export function Slider({ onChange, onValueChange, ...props }: Omit<ComponentProps<"input">, "type"> & Field<number>) {
  return <input data-ui="slider" {...props} type="range" onChange={event => {
    onValueChange?.(event.currentTarget.valueAsNumber);
    onChange?.(event);
  }} />;
}

export function Select({ onChange, onValueChange, ...props }: ComponentProps<"select"> & Field<string>) {
  return <select data-ui="field" {...props} onChange={event => {
    onValueChange?.(event.currentTarget.value);
    onChange?.(event);
  }} />;
}

export function Switch(props: Omit<ComponentProps<typeof Toggle.Root>, "children">) {
  return <Toggle.Root data-ui="switch" {...props}><Toggle.Thumb /></Toggle.Root>;
}

type Tab = { value: string; label: ReactNode; content: ReactNode; disabled?: boolean };
export function Tabs({ items, "aria-label": label, ...props }: Omit<ComponentProps<typeof TabGroup.Root>, "children"> & {
  items: readonly Tab[];
}) {
  return (
    <TabGroup.Root defaultValue={items.find(item => !item.disabled)?.value} {...props}>
      <TabGroup.List data-ui="tabs" aria-label={label}>
        {items.map(item => (
          <TabGroup.Tab key={item.value} value={item.value} disabled={item.disabled}>{item.label}</TabGroup.Tab>
        ))}
      </TabGroup.List>
      {items.map(item => <TabGroup.Panel key={item.value} value={item.value}>{item.content}</TabGroup.Panel>)}
    </TabGroup.Root>
  );
}

export function Table(props: ComponentProps<"table">) {
  return <div data-ui="scroll"><table data-ui="table" {...props} /></div>;
}

export function Progress(props: ComponentProps<"progress">) {
  return <progress max={100} data-ui="progress" {...props} />;
}

export const Images = createContext<Readonly<Record<string, string>>>({});

export function Image({ path, alt, ...props }: Omit<ComponentProps<"img">, "src" | "srcSet"> & { path: string; alt: string }) {
  const images = use(Images);
  const src = Object.hasOwn(images, path) ? images[path] : undefined;
  if (!src) return <Text muted>{alt || "Image unavailable"}</Text>;
  return <img data-ui="image" {...props} srcSet={undefined} src={src} alt={alt} />;
}
