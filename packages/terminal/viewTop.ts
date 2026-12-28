/** The lower edges of two lines of a terminal: the one with the cursor, and the last one with anything in it. */
export interface Edges { cursor: number; row: number }

/**
 * Where a box begins that shows `room` of a terminal whose lines are `line` high. It has the line with the cursor in it and one over that, and
 * what is under it down to its end, or as much of that as leaves a quarter of the box to what is over it.
 * `was`: where it began when those edges were elsewhere, and whether the text stayed since, so that at most the cursor went.
 */
export function viewTop(at: Edges, line: number, room: number, was: Edges & { top: number; stayed: boolean } | null): number {
  const end = at.row - room, most = Math.max(0, Math.floor(room * 3 / 4 / line) - 1);
  const least = (under: number): number => Math.min(at.row, at.cursor + under * line) - room, highest = at.cursor - Math.min(2 * line, room);
  if (!was) return Math.max(0, least(most));
  const few = least(Math.min(5, most));
  // the text stays where it is while a cursor goes about in it, in an editor as in a prompt of several lines, and goes on line by line where it would leave the view
  if (was.stayed && was.row === at.row) return Math.max(0, Math.min(Math.max(was.top, few), highest));
  // else the line with the cursor stays where it is, also when a line or two under it come or go, as they do once somebody begins to type
  const same = was.top + at.cursor - was.cursor, enough = was.row > was.top + room + 1 ? few : least(most);
  return Math.max(0, same <= enough ? enough : same > end + Math.min(2 * line, room / 8) ? end : Math.min(same, highest));
}
