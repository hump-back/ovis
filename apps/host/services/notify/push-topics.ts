import { createHmac } from "node:crypto";

/** How many panes' alerts to one browser carry a Topic. */
const PUSH_TOPICS_MAX = 4;

/**
 * The Topic of an alert to a browser: its push service then keeps only the last alert of the pane for a device that is
 * away, instead of ringing for each once it is back. Keyed, so the service does not learn which pane it is. Google's
 * keeps the alerts of four topics and drops any of the others, so a fifth pane's alerts go without one, and are all kept.
 */
export class PushTopics {
  /** The panes whose alerts to a browser carry one, by endpoint: each until the last of them is no longer kept for it. */
  private readonly topics = new Map<string, Map<string, number>>();

  constructor(private readonly now: () => number, private readonly registered: (endpoint: string) => boolean) {}

  of(endpoint: string, tag: string, ttl: number, privateKey: string): string | undefined {
    for (const known of this.topics.keys()) if (!this.registered(known)) this.topics.delete(known);
    const kept = this.topics.get(endpoint) ?? new Map<string, number>();
    this.topics.set(endpoint, kept);
    const at = this.now();
    for (const [held, until] of kept) if (until <= at) kept.delete(held);
    if (!kept.has(tag) && kept.size >= PUSH_TOPICS_MAX) return undefined;
    kept.set(tag, Math.max(kept.get(tag) ?? 0, at + ttl * 1000));
    return createHmac("sha256", privateKey).update(`push-topic\n${endpoint}\n${tag}`).digest("base64url").slice(0, 32);
  }
}
