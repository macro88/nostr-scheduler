import { plainError } from "./errors.js";

export type HumanField = "content" | "when" | "none";

export type HumanError = {
  sentence: string;
  field: HumanField;
  detail?: string;
};

const emptyNoteSentence = "Add some text before you schedule.";
const threadSentence = "Add at least two parts before you schedule a thread.";
const timeSentence = "Choose a time before you schedule.";
const replySentence = "Choose the note you are replying to.";
const checkSentence = "Check the note, then try again.";

const sentenceRank = [emptyNoteSentence, threadSentence, timeSentence, replySentence];

type Issue = {
  code: string;
  path: string[];
};

function readIssues(text: string): Issue[] | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("[")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return null;
  const issues: Issue[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") return null;
    const record = item as Record<string, unknown>;
    if (typeof record.code !== "string" || !Array.isArray(record.path)) return null;
    const path: string[] = [];
    for (const part of record.path) {
      if (typeof part !== "string" && typeof part !== "number") return null;
      path.push(String(part));
    }
    issues.push({ code: record.code, path });
  }
  return issues;
}

function fromIssue(issue: Issue): HumanError | null {
  const last = issue.path.at(-1);
  if (last === "content" && issue.code === "too_small") return { sentence: emptyNoteSentence, field: "content" };
  if (last === "segments" && issue.code === "too_small") return { sentence: threadSentence, field: "content" };
  if (last === "proposedFireAt") return { sentence: timeSentence, field: "when" };
  if (issue.path.includes("target")) return { sentence: replySentence, field: "none" };
  return null;
}

function fromIssues(issues: Issue[]): HumanError {
  const mapped = issues.flatMap((issue) => {
    const human = fromIssue(issue);
    return human ? [human] : [];
  });
  for (const sentence of sentenceRank) {
    const found = mapped.find((item) => item.sentence === sentence);
    if (found) return found;
  }
  return { sentence: checkSentence, field: "none" };
}

function fieldForSentence(sentence: string): HumanField {
  if (sentence === "Choose a future date and time.") return "when";
  if (sentence.startsWith("This time is further ahead")) return "when";
  if (sentence.startsWith("This event is signed, so the time is frozen")) return "when";
  return "none";
}

function fromValidatorText(text: string): HumanError | null {
  const lower = text.toLowerCase();
  if (lower.includes("too small") && lower.includes("string")) return { sentence: emptyNoteSentence, field: "content" };
  if (lower.includes("too small") && lower.includes("array")) return { sentence: threadSentence, field: "content" };
  if (lower.includes("too small") && lower.includes("number")) return { sentence: timeSentence, field: "when" };
  if (lower.includes("invalid string") && lower.includes("pattern")) return { sentence: replySentence, field: "none" };
  return null;
}

export function humanError(error: unknown): HumanError {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const issues = readIssues(raw);
  if (issues) return fromIssues(issues);
  const validator = fromValidatorText(raw);
  if (validator) return validator;
  const plain = plainError(error);
  const field = fieldForSentence(plain.message);
  if (plain.detail && plain.detail !== plain.message) return { sentence: plain.message, field, detail: plain.detail };
  return { sentence: plain.message, field };
}

export function visibleDetail(error: HumanError, dev: boolean): string | undefined {
  if (!dev || !error.detail || error.detail === error.sentence) return undefined;
  const trimmed = error.detail.trimStart();
  if (trimmed.startsWith("[") || trimmed.startsWith("{") || error.detail.includes("too_small")) return undefined;
  return error.detail;
}
