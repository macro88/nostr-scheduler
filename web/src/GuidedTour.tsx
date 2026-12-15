import { useEffect, useLayoutEffect, useRef } from "react";
import { Button } from "@macro88/ui";
import { activeStep, placeComposeTip, THREAD_TAIL_STROKE, threadCardHung, threadTail, TOUR_STEPS, type ComposeTip, type ComposeTipSeat, type ScreenRect, type ThreadTail, type TourState } from "./tour";

function control(id: string): HTMLElement | null {
  const node = document.querySelector(`[data-tour="${id}"]`);
  return node instanceof HTMLElement ? node : null;
}

function screenRect(node: Element | null): ScreenRect | null {
  if (!(node instanceof HTMLElement)) return null;
  const box = node.getBoundingClientRect();
  return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
}

function firstLineRect(node: Element | null): ScreenRect | null {
  if (!(node instanceof HTMLTextAreaElement)) return null;
  const box = node.getBoundingClientRect();
  if (box.width === 0 && box.height === 0) return null;
  const style = getComputedStyle(node);
  const borderTop = Number.parseFloat(style.borderTopWidth) || 0;
  const borderLeft = Number.parseFloat(style.borderLeftWidth) || 0;
  const borderRight = Number.parseFloat(style.borderRightWidth) || 0;
  const paddingTop = Number.parseFloat(style.paddingTop) || 0;
  const paddingLeft = Number.parseFloat(style.paddingLeft) || 0;
  const paddingRight = Number.parseFloat(style.paddingRight) || 0;
  const fontSize = Number.parseFloat(style.fontSize) || 0;
  const parsedLine = Number.parseFloat(style.lineHeight);
  const lineHeight = Number.isFinite(parsedLine) ? parsedLine : fontSize * 1.55;
  const top = box.top + borderTop + paddingTop;
  return {
    left: box.left + borderLeft + paddingLeft,
    top,
    right: box.right - borderRight - paddingRight,
    bottom: top + lineHeight,
  };
}

function placeholderGlyphs(node: Element | null): ScreenRect | null {
  const line = firstLineRect(node);
  if (!line || !(node instanceof HTMLTextAreaElement)) return null;
  const text = node.value.length > 0 ? "" : node.placeholder;
  if (!text) return null;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const style = getComputedStyle(node);
  // The computed font shorthand can include a line-height and numeric variant that canvas rejects.
  ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const metrics = ctx.measureText(text);
  const ink = (metrics.actualBoundingBoxLeft ?? 0) + (metrics.actualBoundingBoxRight ?? 0);
  const width = Math.max(metrics.width, ink);
  if (width <= 0) return null;
  return { ...line, right: line.left + width };
}

function paintTail(svg: SVGSVGElement, tip: ComposeTip, tail: ThreadTail) {
  const xOf = (x: number) => x - tip.left;
  const yOf = (y: number) => y - tip.top;
  const pts = tail.points.map((point) => ({ x: xOf(point.x), y: yOf(point.y) }));
  const caretMid = xOf((tail.caret.left + tail.caret.right) / 2);
  const caretTop = yOf(tail.caret.top);
  const caretBase = yOf(tail.caret.bottom);
  const half = (tail.caret.right - tail.caret.left) / 2;
  const minY = Math.min(caretTop, ...pts.map((point) => point.y));
  const maxY = Math.max(half, caretBase, ...pts.map((point) => point.y));
  const height = Math.max(1, maxY - minY);
  svg.setAttribute("viewBox", `0 ${minY} ${tip.width} ${height}`);
  svg.style.top = `${minY}px`;
  svg.style.width = `${tip.width}px`;
  svg.style.height = `${height}px`;
  svg.style.display = "block";
  svg.querySelector("polyline")?.setAttribute("points", pts.map((point) => `${point.x},${point.y}`).join(" "));
  svg.querySelector("polygon")?.setAttribute("points", `${caretMid},${caretTop} ${caretMid - half},${caretBase} ${caretMid + half},${caretBase}`);
}

function writeTitle(): HTMLElement | null {
  const node = document.querySelector(".write-pane h1");
  return node instanceof HTMLElement ? node : null;
}

function ringOutset(node: HTMLElement): number {
  const style = getComputedStyle(node);
  const width = Number.parseFloat(style.outlineWidth) || 0;
  const offset = Number.parseFloat(style.outlineOffset) || 0;
  return width + Math.max(0, offset);
}

function placeCard(card: HTMLElement, seat: ComposeTipSeat, ring: number): ComposeTip | null {
  const thread = control("compose-thread");
  const media = control("compose-media");
  if (!thread || !media) return null;
  const summary = media.querySelector("summary");
  const header = document.querySelector("header");
  const write = document.querySelector(".write-pane");
  const tabNodes = [...document.querySelectorAll(".write-pane .tabs .tab")];
  const lastTab = tabNodes.at(-1);
  const tabRow = screenRect(document.querySelector(".write-pane .tabs"));
  const lastTabBox = screenRect(lastTab instanceof HTMLElement ? lastTab : null);
  return placeComposeTip({
    cardWidth: card.offsetWidth || 320,
    cardHeight: card.offsetHeight || 180,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    note: screenRect(control("compose-note")),
    queue: screenRect(document.querySelector(".queue-pane")),
    thread: screenRect(thread),
    media: screenRect(summary instanceof HTMLElement ? summary : media),
    tabs: tabRow && lastTabBox ? { ...tabRow, right: lastTabBox.right } : tabRow,
    when: screenRect(document.querySelector(".date-ctrl")),
    sign: screenRect(document.querySelector("[data-testid=save-draft]")),
    headerBottom: header instanceof HTMLElement ? header.getBoundingClientRect().bottom : 0,
    anchorRight: screenRect(write)?.right ?? screenRect(media)?.right ?? 0,
    heading: screenRect(writeTitle()),
    firstLine: firstLineRect(control("compose-note")),
    reply: screenRect(document.querySelector("[data-testid=kind-reply]")),
    ring,
    seat,
  });
}

type GuidedTourProps = {
  state: TourState;
  onBack: () => void;
  onNext: () => void;
  onSkip: () => void;
};

export function GuidedTour({ state, onNext, onSkip }: GuidedTourProps) {
  const popoverRef = useRef<HTMLDialogElement>(null);
  const tailRef = useRef<SVGSVGElement>(null);
  const step = activeStep(state, TOUR_STEPS);
  const open = step !== undefined;
  const index = state.status === "active" ? state.index : 0;
  const last = index >= TOUR_STEPS.length - 1;

  useLayoutEffect(() => {
    if (!step || step.placement !== "tether") return;
    const card = popoverRef.current;
    if (!card) return;
    let frame = 0;
    const place = () => {
      frame = 0;
      document.documentElement.dataset.tour = "open";
      document.documentElement.dataset.tourStep = step.id;
      if (typeof card.showPopover === "function" && !card.matches(":popover-open")) card.showPopover();
      if (card.offsetWidth === 0 || card.offsetHeight === 0) {
        frame = window.requestAnimationFrame(place);
        return;
      }
      const threadNode = step.id === "thread" ? control("compose-thread") : null;
      const ring = threadNode ? ringOutset(threadNode) : 5;
      const next = placeCard(card, step.seat ?? "thread", ring);
      if (!next) return;
      card.style.top = `${next.top}px`;
      card.style.left = `${next.left}px`;
      card.dataset.placed = "true";
      const threadBox = threadNode ? screenRect(threadNode) : null;
      const glyphs = step.id === "thread" ? placeholderGlyphs(control("compose-note")) : null;
      const hung = step.id === "thread" && threadBox !== null && threadCardHung(next, threadBox, ring);
      const tailSvg = tailRef.current;
      if (hung && threadBox && glyphs && tailSvg) {
        card.dataset.caret = "on";
        card.style.setProperty("--tour-tail-stroke", `${THREAD_TAIL_STROKE}`);
        paintTail(tailSvg, next, threadTail(next, threadBox, glyphs, ring));
      } else {
        delete card.dataset.caret;
        card.style.removeProperty("--tour-tail-stroke");
        if (tailSvg) tailSvg.style.display = "none";
      }
    };
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(place);
    };
    place();
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", schedule);
    let cancel = false;
    const onFonts = () => {
      if (!cancel) schedule();
    };
    document.fonts.addEventListener("loadingdone", onFonts);
    void document.fonts.ready.then(onFonts);
    return () => {
      cancel = true;
      document.fonts.removeEventListener("loadingdone", onFonts);
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      if (frame) window.cancelAnimationFrame(frame);
      delete card.dataset.placed;
      delete card.dataset.caret;
    };
  }, [step]);

  useLayoutEffect(() => {
    const node = popoverRef.current;
    if (!node || !open) return;
    if (typeof node.showPopover === "function" && !node.matches(":popover-open")) node.showPopover();
    return () => {
      if (typeof node.hidePopover === "function" && node.matches(":popover-open")) node.hidePopover();
    };
  }, [open]);

  useLayoutEffect(() => {
    if (step?.id !== "thread") return;
    const thread = control("compose-thread");
    const main = document.querySelector("main");
    if (!thread || !(main instanceof HTMLElement)) return;
    const locked: HTMLElement[] = [];
    for (const node of main.querySelectorAll<HTMLElement>("button, a, input, textarea, select, summary, label")) {
      if (node === thread || thread.contains(node) || node.inert) continue;
      node.inert = true;
      locked.push(node);
    }
    return () => {
      for (const node of locked) node.inert = false;
    };
  }, [step]);

  useLayoutEffect(() => {
    if (!step) return;
    popoverRef.current?.querySelector<HTMLButtonElement>("[data-testid='tour-next']")?.focus();
  }, [step]);

  useEffect(() => {
    if (!open) return;
    document.documentElement.dataset.tour = "open";
    if (step) document.documentElement.dataset.tourStep = step.id;
    return () => {
      delete document.documentElement.dataset.tour;
      delete document.documentElement.dataset.tourStep;
    };
  }, [open, step]);

  useEffect(() => {
    if (!step) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (document.querySelector(".profile-menu")) return;
      event.preventDefault();
      event.stopPropagation();
      onSkip();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [step, onSkip]);

  if (!step) return null;

  return (
    <dialog
      ref={popoverRef}
      className="tour-popover"
      popover="manual"
      aria-labelledby="tour-body"
      data-testid="tour"
      data-tour-step={step.id}
      data-placement={step.placement ?? "bottom"}
      onKeyDown={(event) => {
        event.stopPropagation();
      }}
    >
      {step.id === "thread" ? (
        <svg ref={tailRef} className="tour-tail" aria-hidden="true" data-testid="tour-tail">
          <polyline />
          <polygon />
        </svg>
      ) : null}
      <div className="tour-head">
        <p id="tour-body">{step.body}</p>
        <div className="tour-actions">
          <Button type="button" variant="primary" size="sm" data-testid="tour-next" onClick={onNext}>
            {last ? "Got it" : "Next"}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
