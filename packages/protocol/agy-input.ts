/**
 * Agy can record a bracketed paste with every tab expanded to four spaces.
 * Only project the sent text in that direction. A literal tab in the record
 * cannot be explained by a send containing spaces. Never compact whitespace.
 */
export function agyInputMatches(sent: string, recorded: string): boolean {
  return recorded === sent || (sent.includes("\t") && recorded === sent.replaceAll("\t", "    "));
}
