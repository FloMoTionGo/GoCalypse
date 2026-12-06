/**
 * E-mail addresses for the "your turn" notices (tasks/2026-12-06_correspondence_email).
 *
 * An address is taken strictly but simply: plain ASCII, one @, a dotted domain with a real ending, at most
 * 254 characters. No quoted names, comments, IP literals or non-ASCII (an address a mail provider would
 * have to guess about is an address we do not need). Nothing with a control character or a space gets
 * through, so an address can never carry a second header line into a mail.
 */

const LOCAL_CHARS = "A-Za-z0-9!#$%&'*+/=?^_`{|}~-";
const LOCAL = new RegExp(`^[${LOCAL_CHARS}]+(?:\\.[${LOCAL_CHARS}]+)*$`);
const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const ENDING = /^(?:[A-Za-z]{2,63}|xn--[A-Za-z0-9-]{1,59})$/;

const MIN_LENGTH = 6;
export const MAX_ADDRESS_LENGTH = 254;
const MAX_LOCAL_LENGTH = 64;

/** The address as it will be stored and mailed (trimmed, domain in lower case), or null when it is not one. */
export function parseAddress(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (text.length < MIN_LENGTH || text.length > MAX_ADDRESS_LENGTH) return null;
  const parts = text.split("@");
  if (parts.length !== 2) return null;
  const [local, domain] = parts;
  if (local.length === 0 || local.length > MAX_LOCAL_LENGTH || !LOCAL.test(local)) return null;
  const labels = domain.split(".");
  if (labels.length < 2) return null;
  for (const label of labels) if (!LABEL.test(label)) return null;
  if (!ENDING.test(labels[labels.length - 1])) return null;
  return `${local}@${domain.toLowerCase()}`;
}

/**
 * What a log or an answer may show of an address: the first letter of each part and the ending
 * (florian@outlook.com -> f***@o***.com). Enough to tell two addresses apart, not enough to mail one.
 */
export function maskAddress(address: unknown): string {
  const taken = parseAddress(address);
  if (!taken) return "***";
  const [local, domain] = taken.split("@");
  const labels = domain.split(".");
  return `${local[0]}***@${labels[0][0]}***.${labels[labels.length - 1]}`;
}
