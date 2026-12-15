export const views = ["inbox", "compose", "board", "calendar", "log", "sign", "outliers", "research", "performance", "lookup", "dashboard", "team"] as const;

export type View = (typeof views)[number];

/** First-class destinations — always visible. Queue is the calendar view. */
export const primaryViews = ["compose", "calendar", "sign"] as const satisfies readonly View[];

/** Secondary destinations — always visible, quieter chrome. Board/Dashboard demoted until they earn primary. */
export const moreViews = ["inbox", "log", "board", "dashboard", "outliers", "research", "performance", "lookup", "team"] as const satisfies readonly View[];
