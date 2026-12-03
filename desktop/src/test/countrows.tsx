import { type ComponentType, memo, Profiler } from "react";

export const counts = new Map<string, number>();

const same = (a: Record<string, unknown>, b: Record<string, unknown>) => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.is(a[k], b[k]));
};

type Compared = { compare?: ((a: unknown, b: unknown) => boolean) | null };

export function counted<P extends object>(Real: ComponentType<P>, idOf: (props: P) => string): ComponentType<P> {
  const compare = (Real as unknown as Compared).compare;
  return memo(
    function Counted(props: P) {
      const id = idOf(props);
      return (
        <Profiler id={id} onRender={() => counts.set(id, (counts.get(id) ?? 0) + 1)}>
          <Real {...props} />
        </Profiler>
      );
    },
    (a, b) => (compare ? compare(a, b) : same(a as Record<string, unknown>, b as Record<string, unknown>)),
  ) as unknown as ComponentType<P>;
}
