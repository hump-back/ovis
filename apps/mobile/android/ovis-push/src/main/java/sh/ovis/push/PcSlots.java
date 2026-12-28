package sh.ovis.push;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Iterator;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The relay endpoint each PC was given, one slot per PC: named by the PC's own key (its VAPID public key, which the relay
 * pins the endpoint to), never by the page's address. All PCs behind the Ovis relay share one origin, and one PC can be
 * opened by several addresses (the relay, Tailscale). A slot keeps the pages that lead to its PC (`pages`, the saved PC's
 * key as the app names it, the last used first), and the endpoints it had before (`was`), as a PC pushes to the old one
 * until its page has told it the new one. An app from before the slots kept one endpoint per page origin: those stay slots of
 * their own, one PC's too, until a page that can have its PC drop the others subscribes. The iOS twin is OvisPushCore's PcSlots. No Android in here: PushStore keeps it.
 */
final class PcSlots {
    /** The relay drops an endpoint 60 days after its last push or registration (apps/push-relay/worker.ts ENDPOINT_TTL_SECONDS). */
    static final long RENEW_AFTER_MS = 30L * 24 * 60 * 60 * 1000;
    private static final int WAS_LIMIT = 8;

    static final class Slot {
        final String vapidKey;
        final String endpoint;
        final String token;
        /** when the endpoint was registered; 0 for one from before this was kept */
        final long at;
        final List<String> pages;
        final List<String> was;

        Slot(String vapidKey, String endpoint, String token, long at, List<String> pages, List<String> was) {
            this.vapidKey = vapidKey;
            this.endpoint = endpoint;
            this.token = token;
            this.at = at;
            this.pages = Collections.unmodifiableList(new ArrayList<>(pages));
            this.was = Collections.unmodifiableList(new ArrayList<>(was));
        }

        /** Whether an alert sent to `address` came from this PC. */
        boolean had(String address) {
            return address != null && (address.equals(endpoint) || was.contains(address));
        }

        /** Whether the endpoint is old enough to be registered anew; a clock that was set back says nothing of its age. */
        boolean ageing(long now) {
            return now - at >= RENEW_AFTER_MS || now < at;
        }
    }

    private final List<Slot> slots = new ArrayList<>();

    static PcSlots read(String stored) {
        PcSlots all = new PcSlots();
        JSONArray array;
        try {
            array = new JSONArray(stored);
        } catch (JSONException damaged) {
            return all;
        }
        for (int i = 0; i < array.length(); i++) {
            JSONObject entry = array.optJSONObject(i);
            String endpoint = entry == null ? "" : entry.optString("endpoint", "");
            if (endpoint.isEmpty()) continue;
            all.slots.add(new Slot(entry.optString("vapidKey", ""), endpoint, entry.optString("token", ""), entry.optLong("at", 0), strings(entry.optJSONArray("pages")), strings(entry.optJSONArray("was"))));
        }
        return all;
    }

    /**
     * What an app from before the slots kept: one endpoint per page origin, with the key of the PC it was made for, which
     * for the relay's origin is the PC opened last (`held`). Its age is not known, so it is registered anew at the next chance.
     */
    static PcSlots migrate(String endpoints) {
        PcSlots all = new PcSlots();
        JSONObject json;
        try {
            json = new JSONObject(endpoints == null ? "{}" : endpoints);
        } catch (JSONException damaged) {
            return all;
        }
        for (Iterator<String> origins = json.keys(); origins.hasNext(); ) {
            String origin = origins.next();
            JSONObject entry = json.optJSONObject(origin);
            String endpoint = entry == null ? "" : entry.optString("endpoint", "");
            String vapidKey = entry == null ? "" : entry.optString("vapidKey", "").replace("=", "");
            if (endpoint.isEmpty() || vapidKey.isEmpty()) continue;
            all.slots.add(new Slot(vapidKey, endpoint, entry.optString("token", ""), 0, Collections.singletonList(origin), Collections.emptyList()));
        }
        return all;
    }

    String write() throws JSONException {
        JSONArray array = new JSONArray();
        for (Slot slot : slots) {
            array.put(new JSONObject().put("vapidKey", slot.vapidKey).put("endpoint", slot.endpoint).put("token", slot.token).put("at", slot.at)
                .put("pages", new JSONArray(slot.pages)).put("was", new JSONArray(slot.was)));
        }
        return array.toString();
    }

    /** What the PC with this key has for `page`: the slot the page subscribed for, else any of the PC's, or null. */
    Slot of(String vapidKey, String page) {
        Slot any = null;
        for (Slot slot : slots) {
            if (!slot.vapidKey.equals(vapidKey)) continue;
            if (slot.pages.contains(page)) return slot;
            if (any == null || slot.pages.contains(hosted(page))) any = slot;
        }
        return any;
    }

    /** The PC `page` last subscribed for, or null. */
    Slot at(String page) {
        for (Slot slot : slots) if (slot.pages.contains(page)) return slot;
        return null;
    }

    /** `at`, and for a relay PC that has not subscribed since the update what the app before kept for all of them: maybe another one's, as it was then. */
    Slot held(String page) {
        Slot own = at(page);
        String hosted = hosted(page);
        return own != null || hosted == null ? own : at(hosted);
    }

    /** The PC an alert sent to `endpoint` came from, its present address or an earlier one, or null. */
    Slot sender(String endpoint) {
        for (Slot slot : slots) if (slot.had(endpoint)) return slot;
        return null;
    }

    /**
     * `page` subscribed for the PC with `vapidKey` and was given `endpoint`: a page leads to one PC, the last it subscribed
     * for. `one`: it has the PC drop every other endpoint (`was`), so the PC's slots become one.
     */
    Slot save(String vapidKey, String page, String endpoint, String token, long now, boolean one) {
        Slot before = of(vapidKey, page);
        for (Slot slot : new ArrayList<>(slots)) if (slot != before) leave(slot, page);
        List<String> pages = new ArrayList<>(), was = new ArrayList<>();
        pages.add(page);
        long at = now;
        if (before != null) {
            if (before.endpoint.equals(endpoint)) at = before.at;
            slots.remove(before);
            take(before, pages, was, endpoint);
        }
        for (Slot slot : new ArrayList<>(slots)) {
            if (!one || !slot.vapidKey.equals(vapidKey)) continue;
            slots.remove(slot);
            take(slot, pages, was, endpoint);
        }
        // the page named the relay PC the app before knew by the shared origin alone
        pages.remove(hosted(page));
        Slot saved = new Slot(vapidKey, endpoint, token, at, pages, was);
        slots.add(saved);
        return saved;
    }

    private static void take(Slot from, List<String> pages, List<String> was, String endpoint) {
        for (String page : from.pages) if (!pages.contains(page)) pages.add(page);
        List<String> had = new ArrayList<>(from.was);
        had.add(0, from.endpoint);
        for (String earlier : had) if (!earlier.equals(endpoint) && !was.contains(earlier) && was.size() < WAS_LIMIT) was.add(earlier);
    }

    /** The PC `page` leads to (`held`) pushes to this phone no more. */
    void remove(String page) {
        slots.remove(held(page));
    }

    /**
     * The person removed the saved PC `page`. The PC was not told, so its endpoint stays, for no second one to be made when it
     * is added again. `lastOfOrigin`: no other relay PC is saved there.
     */
    void forget(String page, boolean lastOfOrigin) {
        for (int i = 0; i < slots.size(); i++) {
            Slot slot = slots.get(i);
            List<String> pages = new ArrayList<>(slot.pages);
            if (pages.remove(page) | (lastOfOrigin && pages.remove(hosted(page)))) slots.set(i, new Slot(slot.vapidKey, slot.endpoint, slot.token, slot.at, pages, slot.was));
        }
    }

    /** Whether some PC of the app still has an endpoint made for another token than `token`: nothing it sends arrives. */
    boolean stale(String token) {
        for (Slot slot : slots) if (!slot.pages.isEmpty() && !slot.token.equals(token)) return true;
        return false;
    }

    /** The origin a relay PC's page (`<origin>/s/<id>/`) shares with every other's, or null. */
    private static String hosted(String page) {
        int scope = page.indexOf("/s/");
        return scope < 0 ? null : page.substring(0, scope);
    }

    private void leave(Slot slot, String page) {
        if (!slot.pages.contains(page)) return;
        List<String> pages = new ArrayList<>(slot.pages);
        pages.remove(page);
        int place = slots.indexOf(slot);
        slots.remove(place);
        if (!pages.isEmpty()) slots.add(place, new Slot(slot.vapidKey, slot.endpoint, slot.token, slot.at, pages, slot.was));
    }

    private static List<String> strings(JSONArray array) {
        List<String> list = new ArrayList<>();
        for (int i = 0; array != null && i < array.length(); i++) {
            String value = array.optString(i, "");
            if (!value.isEmpty()) list.add(value);
        }
        return list;
    }
}
