import { useEffect, useState } from "react";
import { Modal } from "@/components/Modal";
import { api, ws } from "@/lib/api";

export const isImageName = (name: string) => /\.(png|jpe?g|gif|webp)$/i.test(name);

export const attachmentLabel = (name: string) => name.replace(/^\d{8}-\d{6}-/, "");

function useAttachmentUrl(slug: string, name: string): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (typeof URL.createObjectURL !== "function") return;
    let made: string | null = null;
    let cancelled = false;
    api()
      .blob(`${ws(slug)}/chat/attachments/${encodeURIComponent(name)}`)
      .then((blob) => {
        if (cancelled) return;
        made = URL.createObjectURL(blob);
        setUrl(made);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [slug, name]);
  return url;
}

export function AttachmentThumb({ slug, name, large }: { slug: string; name: string; large?: boolean }) {
  const url = useAttachmentUrl(slug, name);
  const [open, setOpen] = useState(false);
  const label = attachmentLabel(name);
  if (!url) return null;
  return (
    <>
      <button
        type="button"
        className={`chat-thumb${large ? " is-large" : ""}`}
        aria-label={`View ${label}`}
        title={`View ${label}`}
        onClick={(e) => {
          e.currentTarget.focus();
          setOpen(true);
        }}
      >
        <img src={url} alt="" />
      </button>
      {open && (
        <Modal title={label} onClose={() => setOpen(false)} width={880}>
          <img className="chat-thumb-full" src={url} alt={label} />
        </Modal>
      )}
    </>
  );
}
