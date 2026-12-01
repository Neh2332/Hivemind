import type { ElementType, HTMLAttributes } from "react";
import "./Card.css";

export type CardVariant = "default" | "selected" | "attention" | "failure" | "outline";

interface Props extends HTMLAttributes<HTMLElement> {
  variant?: CardVariant;
  small?: boolean;
  as?: ElementType;
}

export function Card({ variant = "default", small, as: Tag = "div", className, ...rest }: Props) {
  const classes = ["hm-card", variant !== "default" && `hm-card--${variant}`, small && "hm-card--small", className].filter(Boolean).join(" ");
  return <Tag className={classes} {...rest} />;
}
