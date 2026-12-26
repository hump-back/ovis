/**
 * Whether a PC opens the new screens first: `/`, and every link of today's that they can show, for each device where
 * nobody chose today's. Release 0.6 turns it on. OVIS_NEW_FIRST=1 or =0 says otherwise for one server.
 */
export const NEW_FIRST = false;
/** The `<meta>` by which a page knows that its PC does. */
export const FIRST = "ovis-new-first";

/** What a device keeps under its name for all windows: "today" where somebody chose today's screens. */
export const SCREENS = "ovis:screens";
/** And for one window: it stays with today's, which somebody opened for something only those have. */
export const VISIT = "ovis:next-stay";
/** Says so in an address of today's. Its value is the new screen to come back to, after `/next`, or anything else for none. */
export const TODAY = "today";
