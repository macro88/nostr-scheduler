const NAME_LIMIT = 80;
const ABOUT_LIMIT = 280;
const URL_LIMIT = 512;
const NIP05_LIMIT = 256;

function textField(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function clip(value: string, limit: number): string | null {
  if (value.length === 0) return null;
  return value.length <= limit ? value : value.slice(0, limit);
}

export type Kind0Profile = {
  readonly name: string | null;
  readonly about: string | null;
  readonly picture: string | null;
  readonly banner: string | null;
  readonly nip05: string | null;
  readonly website: string | null;
};

const EMPTY: Kind0Profile = {
  name: null,
  about: null,
  picture: null,
  banner: null,
  nip05: null,
  website: null,
};

export function parseKind0Profile(content: string): Kind0Profile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return EMPTY;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return EMPTY;
  const record = parsed as Record<string, unknown>;
  return {
    name: clip(textField(record.display_name) || textField(record.name), NAME_LIMIT),
    about: clip(textField(record.about), ABOUT_LIMIT),
    picture: clip(textField(record.picture), URL_LIMIT),
    banner: clip(textField(record.banner), URL_LIMIT),
    nip05: clip(textField(record.nip05), NIP05_LIMIT),
    website: clip(textField(record.website) || textField(record.lud16), URL_LIMIT),
  };
}