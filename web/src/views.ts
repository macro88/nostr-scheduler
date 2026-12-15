export const views = ["inbox", "compose", "board", "calendar", "log", "sign", "outliers", "research", "performance", "lookup", "dashboard", "team"] as const;

export type View = (typeof views)[number];

/** Queue is the calendar view. */
export const primaryViews = ["compose", "board", "calendar", "sign"] as const satisfies readonly View[];

export const moreViews = ["inbox", "log", "dashboard", "outliers", "research", "performance", "lookup", "team"] as const satisfies readonly View[];
