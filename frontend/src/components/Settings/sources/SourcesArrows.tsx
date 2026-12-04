import { useLayoutEffect, useState, type JSX, type RefObject } from "react";
import type { BoardEdge } from "./sourcesModel";

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

type Boxes = Readonly<Record<string, Box>>;

const ZERO: Box = { left: 0, right: 0, top: 0, bottom: 0 };

/** Each card's box relative to the board, found by its `data-source-card` id. */
function measure(board: HTMLElement): Boxes {
  const origin = board.getBoundingClientRect();
  const out: Record<string, Box> = {};
  board.querySelectorAll<HTMLElement>("[data-source-card]").forEach((el) => {
    const r = el.getBoundingClientRect();
    out[el.dataset.sourceCard ?? ""] = {
      left: r.left - origin.left,
      right: r.right - origin.left,
      top: r.top - origin.top,
      bottom: r.bottom - origin.top,
    };
  });
  return out;
}

/** From the right edge of one card to the left edge of the next column's card. */
function pathOf(from: Box, to: Box): string {
  const x1 = from.right;
  const y1 = (from.top + from.bottom) / 2;
  const x2 = to.left;
  const y2 = (to.top + to.bottom) / 2;
  const bend = Math.max((x2 - x1) / 2, 0);
  return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
}

/**
 * The arrows between the columns, drawn from the dependency table
 * (`shared/sourcesBoard.ts`), behind the cards. Only where the columns stand side by
 * side (`lg`); stacked on a tablet in portrait (820 px), they are hidden.
 */
export default function SourcesArrows({
  edges,
  boardRef,
}: {
  edges: readonly BoardEdge[];
  boardRef: RefObject<HTMLElement | null>;
}): JSX.Element {
  const [boxes, setBoxes] = useState<Boxes>({});

  useLayoutEffect(() => {
    const board = boardRef.current;
    if (!board) return;
    const update = (): void => setBoxes(measure(board));
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(board);
    return () => observer.disconnect();
  }, [boardRef, edges]);

  return (
    <svg
      aria-hidden="true"
      data-testid="sources-arrows"
      className="pointer-events-none absolute inset-0 hidden lg:block"
      style={{ width: "100%", height: "100%", overflow: "visible", zIndex: 0 }}
    >
      <defs>
        <marker
          id="sources-arrow-head"
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="6"
          markerHeight="6"
          orient="auto-start-reverse"
        >
          <path d="M 0 0 L 10 5 L 0 10 z" style={{ fill: "context-stroke" }} />
        </marker>
      </defs>
      {edges.map((e) => (
        <path
          key={`${e.from}-${e.to}`}
          data-edge={`${e.from}->${e.to}`}
          data-lit={e.lit ? "true" : "false"}
          d={pathOf(boxes[e.from] ?? ZERO, boxes[e.to] ?? ZERO)}
          fill="none"
          markerEnd="url(#sources-arrow-head)"
          style={{
            stroke: e.lit ? "var(--ts-accent)" : "var(--ts-muted)",
            strokeWidth: e.lit ? 2 : 1.5,
            strokeDasharray: e.lit ? undefined : "4 4",
            opacity: e.lit ? 0.9 : 0.5,
          }}
        />
      ))}
    </svg>
  );
}
