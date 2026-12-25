export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9_-]{1,38}$/;

export function normalizeUsername(value: string) {
  return value.trim().toLowerCase();
}

export function isUsername(value: string) {
  return USERNAME_PATTERN.test(normalizeUsername(value));
}
