package sh.ovis.push;

import static org.junit.Assert.*;

import java.util.Arrays;
import java.util.Collections;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

/** The iOS twin: PcSlotsTests in OvisPushCore. */
public class PcSlotsTest {
    private static final String A = "https://app.ovis.sh/s/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/";
    private static final String B = "https://app.ovis.sh/s/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/";
    private static final String TAILNET = "https://desk.tail1e211e.ts.net";
    private static final String HOSTED = "https://app.ovis.sh";
    private static final long DAY = 24L * 60 * 60 * 1000;

    private static String address(String id) {
        return "https://push.ovis.sh/v1/push/" + id;
    }

    private static PcSlots again(PcSlots slots) throws JSONException {
        return PcSlots.read(slots.write());
    }

    @Test public void pcsBehindOneOriginKeepAnAddressEach() throws JSONException {
        PcSlots slots = new PcSlots();
        slots.save("keyA", A, address("a"), "t", 5, true);
        slots.save("keyB", B, address("b"), "t", 6, true);
        slots = again(slots);
        // A opened again finds its own, so nothing is registered, and each page turns off its own
        assertEquals(address("a"), slots.of("keyA", A).endpoint);
        assertEquals(address("a"), slots.at(A).endpoint);
        assertEquals(address("b"), slots.at(B).endpoint);
        assertEquals(Collections.singletonList(A), slots.sender(address("a")).pages);
        slots.remove(A);
        assertNull(slots.at(A));
        assertNull(slots.sender(address("a")));
        assertEquals(address("b"), slots.at(B).endpoint);
    }

    @Test public void onePcOpenedByTwoAddressesHasOneSlot() throws JSONException {
        PcSlots slots = new PcSlots();
        slots.save("keyA", TAILNET, address("a"), "t", 5, true);
        slots.save("keyA", A, slots.of("keyA", A).endpoint, "t", 9, true);
        slots = again(slots);
        assertEquals(Arrays.asList(A, TAILNET), slots.sender(address("a")).pages);
        assertEquals(5, slots.of("keyA", A).at);
        slots.remove(TAILNET);
        assertNull(slots.at(A));
    }

    @Test public void anAlertToAnEarlierAddressStillNamesItsPc() throws JSONException {
        PcSlots slots = new PcSlots();
        for (int i = 0; i < 12; i++) slots.save("keyA", A, address("a" + i), "t", i, true);
        slots = again(slots);
        assertEquals(address("a11"), slots.of("keyA", A).endpoint);
        assertEquals(11, slots.of("keyA", A).at);
        assertEquals(A, slots.sender(address("a10")).pages.get(0));
        assertEquals(A, slots.sender(address("a3")).pages.get(0));
        assertNull(slots.sender(address("a2")));
        assertNull(slots.sender(null));
    }

    @Test public void aPageLeadsToOnePcTheLastItSubscribedFor() throws JSONException {
        PcSlots slots = new PcSlots();
        slots.save("old", TAILNET, address("a"), "t", 5, true);
        slots.save("old", A, address("a"), "t", 5, true);
        // another PC answers at the address now
        slots.save("new", TAILNET, address("b"), "t", 6, true);
        slots = again(slots);
        assertEquals(address("b"), slots.at(TAILNET).endpoint);
        assertEquals(Collections.singletonList(A), slots.sender(address("a")).pages);
        slots.save("new", A, address("b"), "t", 7, true);
        assertNull(slots.of("old", A));
    }

    @Test public void takesOverWhatAnAppFromBeforeKept() throws JSONException {
        JSONObject kept = new JSONObject()
            .put("https://app.ovis.sh", new JSONObject().put("endpoint", address("b")).put("token", "t").put("vapidKey", "keyB"))
            .put(TAILNET, new JSONObject().put("endpoint", address("a")).put("token", "t").put("vapidKey", "keyA"))
            .put("http://half.lan", new JSONObject().put("endpoint", address("x")))
            .put("http://empty.lan", new JSONObject());
        PcSlots slots = again(PcSlots.migrate(kept.toString()));
        assertEquals(address("a"), slots.at(TAILNET).endpoint);
        assertEquals(Collections.singletonList("https://app.ovis.sh"), slots.sender(address("b")).pages);
        assertNull(slots.at("http://half.lan"));
        // the relay PC opened last keeps its address; another one never takes it
        assertEquals(address("b"), slots.of("keyB", B).endpoint);
        assertNull(slots.of("keyC", A));
        assertTrue(slots.of("keyB", B).ageing(DAY * 20000));
        assertNull(PcSlots.migrate("{damaged").at(TAILNET));
        assertNull(PcSlots.migrate(null).at(TAILNET));
    }

    private static PcSlots keptUnderTwoOrigins() throws JSONException {
        return PcSlots.migrate(new JSONObject()
            .put(HOSTED, new JSONObject().put("endpoint", address("r")).put("token", "t").put("vapidKey", "keyA="))
            .put(TAILNET, new JSONObject().put("endpoint", address("d")).put("token", "t").put("vapidKey", "keyA")).toString());
    }

    @Test public void aRelayPageReachesWhatTheAppBeforeKeptForItsOrigin() throws JSONException {
        PcSlots slots = again(keptUnderTwoOrigins());
        assertNull(slots.at(A));
        assertEquals(address("r"), slots.held(A).endpoint);
        assertNull(slots.held("https://other.lan"));
        slots.remove(A);
        assertNull(slots.held(A));
        assertNull(slots.sender(address("r")));
        assertEquals(address("d"), slots.held(TAILNET).endpoint);
    }

    @Test public void aRelayPageTakesOverWhatTheAppBeforeKept() throws JSONException {
        PcSlots slots = keptUnderTwoOrigins();
        assertEquals(address("r"), slots.of("keyA", A).endpoint);
        slots.save("keyA", A, address("r"), "t", 5, false);
        assertEquals(Collections.singletonList(A), slots.at(A).pages);
        assertNull(slots.held(B));
    }

    /** An older PC's page asks for one address, has the PC drop it, and then the app: each of the two has to come up. */
    @Test public void eachAddressOfOnePcStillTurnsOffItsOwn() throws JSONException {
        PcSlots slots = keptUnderTwoOrigins();
        slots.save("keyA", TAILNET, slots.of("keyA", TAILNET).endpoint, "t", 5, false);
        assertEquals(address("d"), slots.held(TAILNET).endpoint);
        slots.remove(TAILNET);
        assertEquals(address("r"), slots.held(A).endpoint);
    }

    @Test public void aPageThatCanHaveThePcDropTheOthersMakesThemOne() throws JSONException {
        PcSlots slots = keptUnderTwoOrigins();
        PcSlots.Slot saved = slots.save("keyA", TAILNET, address("n"), "t", 5, true);
        assertEquals(Arrays.asList(address("d"), address("r")), saved.was);
        assertEquals(5, saved.at);
        assertSame(saved, slots.sender(address("r")));
        assertEquals(address("n"), slots.of("keyA", A).endpoint);
    }

    @Test public void aRemovedPcIsNoneToOpenAndKeepsItsAddress() throws JSONException {
        PcSlots slots = keptUnderTwoOrigins();
        slots.forget(TAILNET, false);
        assertTrue(slots.stale("t2"));
        slots.forget(A, true);
        assertFalse(slots.stale("t2"));
        assertNull(slots.held(A));
        slots.save("keyB", B, address("b"), "t2", 5, true);
        slots.forget(B, true);
        // added again it has no second one made, at which an older PC would ring too
        assertEquals(address("b"), again(slots).of("keyB", B).endpoint);
    }

    @Test public void anAddressIsRegisteredAnewAfterThirtyDays() {
        PcSlots.Slot slot = new PcSlots.Slot("k", address("a"), "t", 100 * DAY, Collections.singletonList(A), Collections.emptyList());
        assertFalse(slot.ageing(100 * DAY));
        assertFalse(slot.ageing(130 * DAY - 1));
        assertTrue(slot.ageing(130 * DAY));
        assertTrue(slot.ageing(99 * DAY));
    }

    @Test public void tellsAnAddressOfAReplacedToken() throws JSONException {
        PcSlots slots = new PcSlots();
        assertFalse(slots.stale("t2"));
        slots.save("keyA", A, address("a"), "t1", 1, true);
        slots.save("keyB", B, address("b"), "t2", 1, true);
        assertTrue(slots.stale("t2"));
        slots.save("keyA", A, address("a2"), "t2", 2, true);
        assertFalse(slots.stale("t2"));
    }

    @Test public void aLateAlertTellsWhenItWasSent() {
        assertEquals(1000, OvisMessagingService.sentAt(1000, 5000));
        assertEquals(5000, OvisMessagingService.sentAt(0, 5000));
        assertEquals(5000, OvisMessagingService.sentAt(9000, 5000));
    }
}
