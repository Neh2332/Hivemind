import { useFilesNav } from "@/lib/filesNav";
import { relPath } from "../derive";
import { useChatEnv } from "../env";

interface Props {
  path: string;
  line?: number | null;
  label?: string;
}

export function FileLink({ path, line = null, label }: Props) {
  const { root } = useChatEnv();
  const rel = relPath(path, root);
  return (
    <button type="button" className="chat-filelink" title={`Open ${rel} in Files`} onClick={() => useFilesNav.getState().open(rel, line)}>
      {label ?? rel}
      {line ? `:${line}` : ""}
    </button>
  );
}
