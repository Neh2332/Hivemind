const listeners = new Set<(message: string) => void>();

export const onAnnounce = (listener: (message: string) => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const announce = (message: string) => listeners.forEach((l) => l(message));
