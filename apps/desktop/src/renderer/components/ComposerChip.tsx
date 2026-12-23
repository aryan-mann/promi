import type { LucideIcon } from "lucide-react";
import { ChevronUp } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "@/lib/utils";
import { Button } from "./ui/button.js";

type ChipContent = {
  children: ReactNode;
  icon?: LucideIcon;
  tone?: "neutral" | "accent" | "attention";
  /** Add an upward affordance; the caller owns its popover or menu. */
  disclosure?: boolean;
  trailing?: ReactNode;
};
type ChipButton = { as?: "button" } & Omit<ComponentProps<typeof Button>, "children" | "unstyled" | "variant" | "size">;
type ChipStatus = { as: "span" } & Omit<ComponentProps<"span">, "children">;

export function ComposerChip({ children, icon: Icon, tone = "neutral", disclosure, trailing, className, ...props }: ChipContent & (ChipButton | ChipStatus)) {
  const content = <>
    {Icon ? <Icon className="composer-chip-icon" aria-hidden="true" /> : null}
    <span className="composer-chip-label">{children}</span>
    {trailing}
    {disclosure ? <ChevronUp className="composer-chip-icon composer-chip-chevron" aria-hidden="true" /> : null}
  </>;
  const style = cn("composer-chip", className);
  if (props.as === "span") {
    const { as: _, ...span } = props;
    return <span {...span} className={style} data-tone={tone}>{content}</span>;
  }
  const { as: _, ...button } = props;
  return <Button type="button" unstyled {...button} className={style} data-tone={tone}>{content}</Button>;
}
