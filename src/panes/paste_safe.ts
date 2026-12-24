/**
 * Pasted text without control characters. A shell marks a paste with `ESC[200~` and `ESC[201~`: text from a web
 * page that contains the second one would end the paste early, and the rest would run as a command.
 */
// eslint-disable-next-line no-control-regex
export const pasteSafe = (text: string) => text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\x80-\x9f]/g, "");
