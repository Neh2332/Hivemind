import { create } from "zustand";

const useLocks = create<Record<string, boolean>>(() => ({}));

export const setAnswering = (slug: string, on: boolean) => useLocks.setState((s) => (!!s[slug] === on ? s : { ...s, [slug]: on }));

export const useAnswering = (slug: string | null) => useLocks((s) => (slug ? !!s[slug] : false));
