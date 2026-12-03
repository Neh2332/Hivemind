import { memo } from "react";
import { Markdown } from "@/components/Markdown";

export const MarkdownBlock = memo(function MarkdownBlock({ text }: { text: string }) {
  return <Markdown text={text} />;
});
