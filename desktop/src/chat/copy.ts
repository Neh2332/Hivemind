import { toast } from "@/lib/toast";
import { announce } from "./announce";

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    toast("error", "Couldn't copy", "The clipboard is not available.");
    return false;
  }
  announce("Copied");
  return true;
}
