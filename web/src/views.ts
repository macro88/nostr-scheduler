export const views = ["inbox", "compose", "board", "calendar", "log", "sign", "outliers", "research", "performance", "lookup", "dashboard", "team"] as const;

export type View = (typeof views)[number];

export const primaryViews = ["dashboard", "inbox", "compose", "board", "sign"] as const satisfies readonly View[];

export const moreViews = ["calendar", "log", "outliers", "research", "performance", "lookup", "team"] as const satisfies readonly View[];
