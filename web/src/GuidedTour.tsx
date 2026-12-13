import { useEffect, useLayoutEffect, useRef } from "react";
import { Button } from "@macro88/ui";
import { activeStep, TOUR_STEPS, type TourState } from "./tour";

type GuidedTourProps = {
  state: TourState;
  onBack: () => void;
  onNext: () => void;
  onSkip: () => void;
};

export function GuidedTour({ state, onBack, onNext, onSkip }: GuidedTourProps) {
  const popoverRef = useRef<HTMLDivElement>(null);
  const step = activeStep(state, TOUR_STEPS);
  const open = step !== undefined;
  const index = state.status === "active" ? state.index : 0;
  const last = index >= TOUR_STEPS.length - 1;

  useLayoutEffect(() => {
    if (!step) return;
    const found = document.querySelector(step.target);
    if (!(found instanceof HTMLElement)) return;
    found.setAttribute("data-tour-current", "true");
    found.style.setProperty("anchor-name", "--tour-target");
    return () => {
      found.removeAttribute("data-tour-current");
      found.style.removeProperty("anchor-name");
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
    if (!step) return;
    popoverRef.current?.querySelector<HTMLButtonElement>("[data-testid='tour-next']")?.focus();
  }, [step]);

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
    <div
      ref={popoverRef}
      className="tour-popover"
      popover="manual"
      role="dialog"
      aria-labelledby="tour-title"
      aria-describedby="tour-body"
      data-testid="tour"
      data-tour-step={step.id}
      data-placement={step.placement ?? "bottom"}
      onKeyDown={(event) => {
        event.stopPropagation();
      }}
    >
      <p className="tour-count">
        {index + 1} of {TOUR_STEPS.length}
      </p>
      <h2 id="tour-title">{step.title}</h2>
      <p id="tour-body">{step.body}</p>
      <div className="tour-actions">
        <Button type="button" variant="ghost" data-testid="tour-skip" onClick={onSkip}>
          Skip tour
        </Button>
        <div className="tour-actions-nav">
          <Button type="button" variant="outline" data-testid="tour-back" onClick={onBack} disabled={index === 0}>
            Back
          </Button>
          <Button type="button" variant="primary" data-testid="tour-next" onClick={onNext}>
            {last ? "Done" : "Next"}
          </Button>
        </div>
      </div>
    </div>
  );
}
