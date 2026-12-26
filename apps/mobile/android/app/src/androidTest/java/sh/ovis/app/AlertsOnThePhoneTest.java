package sh.ovis.app;

import static org.junit.Assert.*;

import android.Manifest;
import android.content.Context;
import android.os.Build;
import android.os.SystemClock;
import android.service.notification.StatusBarNotification;
import android.webkit.WebView;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.Map;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import sh.ovis.push.PushPhone;

/**
 * Two PCs behind the Ovis relay, whose pages share the hosted app's origin, on one phone: each page reads, closes and ends
 * its own PC's alerts alone, and a tap opens the PC that asked. The pushes come as FCM hands them over; registering at the
 * relay needs a Firebase project, which no build here has, so the endpoints are put in place.
 */
@RunWith(AndroidJUnit4.class)
public class AlertsOnThePhoneTest {
    private static final String A_ID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", B_ID = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    private static final String A = BuildConfig.APP_ORIGIN + "/s/" + A_ID + "/", B = BuildConfig.APP_ORIGIN + "/s/" + B_ID + "/";
    private static final String A_ENDPOINT = "https://push.ovis.sh/v1/push/a", B_ENDPOINT = "https://push.ovis.sh/v1/push/b";
    private Context context;

    @Before
    public void twoPcs() throws Exception {
        context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        if (Build.VERSION.SDK_INT >= 33) {
            InstrumentationRegistry.getInstrumentation().getUiAutomation().grantRuntimePermission(context.getPackageName(), Manifest.permission.POST_NOTIFICATIONS);
        }
        PushPhone.reset(context);
        PCStore.remember(context, B);
        PCStore.remember(context, A);
        PushPhone.subscribed(context, A, "keyA", A_ENDPOINT, "t1");
        PushPhone.subscribed(context, B, "keyB", B_ENDPOINT, "t1");
        PCStore.open(context, A, null);
    }

    @After
    public void clean() {
        PushPhone.reset(context);
        PCStore.forget(context, A);
        PCStore.forget(context, B);
    }

    private static JSONObject question(String mark, String endpoint, String serverId, String pane) throws Exception {
        JSONObject alert = new JSONObject().put("title", mark).put("body", "waiting for your input").put("tag", mark + "-" + pane).put("pane_id", pane).put("kind", "input");
        return endpoint == null ? alert : alert.put("endpoint", endpoint).put("server_id", serverId);
    }

    private static String script(ActivityScenario<MainActivity> scenario, String source) throws InterruptedException {
        BlockingQueue<String> answer = new LinkedBlockingQueue<>();
        scenario.onActivity((activity) -> {
            WebView view = activity.getBridge() == null ? null : activity.getBridge().getWebView();
            if (view == null) answer.add("null");
            else view.evaluateJavascript(source, answer::add);
        });
        String value = answer.poll(5, TimeUnit.SECONDS);
        return value == null ? "null" : value;
    }

    private static void awaitPage(ActivityScenario<MainActivity> scenario, String page) throws InterruptedException {
        long deadline = SystemClock.uptimeMillis() + 30_000;
        String last = null;
        while (SystemClock.uptimeMillis() < deadline) {
            last = script(scenario, "location.href + (window.Capacitor && Capacitor.nativePromise ? ' ready' : '')");
            if (last.startsWith("\"" + page) && last.endsWith(" ready\"")) return;
            SystemClock.sleep(100);
        }
        throw new AssertionError(page + " never came up (last at " + last + ")");
    }

    /** What the page gets of the app's push plugin, asked as the client asks. */
    private static JSONObject plugin(ActivityScenario<MainActivity> scenario, String method, String options) throws Exception {
        script(scenario, "window.__said = null; Capacitor.nativePromise('OvisPush', '" + method + "', " + options + ").then((said) => { window.__said = JSON.stringify({ said: said ?? null }); }, (error) => { window.__said = JSON.stringify({ refused: String(error.code) }); }); 0");
        for (int tries = 0; tries < 100; tries++) {
            String said = script(scenario, "window.__said");
            if (!said.equals("null")) return new JSONObject((String) new org.json.JSONTokener(said).nextValue());
            SystemClock.sleep(50);
        }
        throw new AssertionError("no answer to " + method);
    }

    @Test
    public void aPageReadsAndClosesItsOwnPcsAlertsAlone() throws Exception {
        long sent = System.currentTimeMillis() - 3_600_000;
        PushPhone.arrives(context, question("a", A_ENDPOINT, A_ID, "w1:p1"), sent);
        PushPhone.arrives(context, question("b", B_ENDPOINT, B_ID, "w1:p1"), sent);
        PushPhone.arrives(context, question("old", null, null, "w1:p1"), 0);
        Map<String, StatusBarNotification> up = PushPhone.up(context, 3);
        assertEquals(up.keySet().toString(), 3, up.size());
        assertEquals("an alert that comes late says when it was sent", sent, up.get("a-w1:p1").getNotification().when);
        assertTrue(up.get("a-w1:p1").getNotification().extras.getBoolean(android.app.Notification.EXTRA_SHOW_WHEN));
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            awaitPage(scenario, A);
            JSONArray alerts = plugin(scenario, "listAlerts", "{}").getJSONObject("said").getJSONArray("alerts");
            assertEquals(alerts.toString(), 1, alerts.length());
            JSONObject mine = alerts.getJSONObject(0);
            assertEquals("w1:p1", mine.getString("pane_id"));
            assertEquals("input", mine.getString("kind"));
            assertTrue(mine.isNull("machine_id"));
            // the same pane asks again before the page closes what it saw: the new question stays
            PushPhone.arrives(context, question("a", A_ENDPOINT, A_ID, "w1:p1"), sent + 1);
            plugin(scenario, "dismiss", new JSONObject().put("ids", new JSONArray().put(mine.getString("id"))).toString());
            assertEquals("[a-w1:p1, b-w1:p1, old-w1:p1]", PushPhone.up(context, 3).keySet().toString());
            // the system lists the one before for a moment
            JSONObject next = mine;
            for (int tries = 0; tries < 50 && next.getString("id").equals(mine.getString("id")); tries++) {
                next = plugin(scenario, "listAlerts", "{}").getJSONObject("said").getJSONArray("alerts").getJSONObject(0);
            }
            plugin(scenario, "dismiss", new JSONObject().put("ids", new JSONArray().put(next.getString("id"))).toString());
            assertEquals("[b-w1:p1, old-w1:p1]", PushPhone.up(context, 2).keySet().toString());
            // the app's own page or no PC's page: nobody's alerts, nobody's endpoint
            assertEquals(A_ENDPOINT, endpoint(plugin(scenario, "getSubscription", "{ endpointOnly: true }")));
            plugin(scenario, "unsubscribe", "{}");
            assertNull(endpoint(plugin(scenario, "getSubscription", "{ endpointOnly: true }")));
        }
        // the other PC's was not touched
        PCStore.open(context, B, null);
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            awaitPage(scenario, B);
            assertEquals(B_ENDPOINT, endpoint(plugin(scenario, "getSubscription", "{ endpointOnly: true }")));
        }
    }

    @Test
    public void aTapOpensThePcThatAsked() throws Exception {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            awaitPage(scenario, A);
            PushPhone.arrives(context, question("b", B_ENDPOINT, B_ID, "w1:p1"), 0);
            PushPhone.up(context, 1).get("b-w1:p1").getNotification().contentIntent.send();
            long deadline = SystemClock.uptimeMillis() + 15_000;
            while (!B.equals(PCStore.current(context)) && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(100);
            assertEquals(B, PCStore.current(context));
        }
    }

    @Test
    public void anotherTokenHasThePageSubscribeAgainAndSaysSoUntilEveryPcWasOpened() throws Exception {
        PushPhone.newToken(context, "t1");
        assertEquals(0, PushPhone.up(context, 0).size());
        PushPhone.newToken(context, "t2");
        assertEquals("[ovis-moved]", PushPhone.up(context, 1).keySet().toString());
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            awaitPage(scenario, A);
            assertNull(endpoint(plugin(scenario, "getSubscription", "{}")));
            // turning alerts off still reaches the PC
            assertEquals(A_ENDPOINT, endpoint(plugin(scenario, "getSubscription", "{ endpointOnly: true }")));
            plugin(scenario, "unsubscribe", "{}");
            assertEquals(1, PushPhone.up(context, 1).size());
        }
        PCStore.open(context, B, null);
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            awaitPage(scenario, B);
            plugin(scenario, "unsubscribe", "{}");
            assertEquals(0, PushPhone.up(context, 0).size());
        }
    }

    @Test
    public void aPageThatCameUpMeanwhileIsNotGivenAnotherPcsAddress() {
        assertEquals("no_pc", PushPhone.subscribes(context, A, B, "keyA"));
        assertEquals(B_ENDPOINT, PushPhone.endpointOf(context, B));
        assertNull(PushPhone.subscribes(context, A, A, "keyA"));
        assertEquals(A_ENDPOINT, PushPhone.endpointOf(context, A));
    }

    @Test
    public void aTokenThatCameWhileAPageSubscribedStillCounts() throws Exception {
        assertNull(PushPhone.subscribes(context, A, A, "keyA", () -> PushPhone.newToken(context, "t2")));
        SystemClock.sleep(500);
        assertEquals("[ovis-moved]", PushPhone.up(context, 1).keySet().toString());
    }

    @Test
    public void theNoticeDoesNotOutliveTheLastPcOpened() throws Exception {
        PCStore.forget(context, A);
        PushPhone.newTokenAsTheLastPcOpens(context, "t2", B, "keyB", B_ENDPOINT + "2");
        SystemClock.sleep(1000);
        assertEquals("[]", PushPhone.up(context, 0).keySet().toString());
    }

    @Test
    public void aRemovedPcAsksForNothing() throws Exception {
        PushPhone.newToken(context, "t2");
        assertEquals(1, PushPhone.up(context, 1).size());
        PCStore.forget(context, A);
        PCStore.forget(context, B);
        assertEquals(0, PushPhone.up(context, 0).size());
        PushPhone.newToken(context, "t3");
        assertEquals(0, PushPhone.up(context, 0).size());
    }

    @Test
    public void afterTheUpdateARelayPageStillTurnsOffWhatTheAppBeforeKept() throws Exception {
        PushPhone.keptBefore(context, new JSONObject().put(BuildConfig.APP_ORIGIN, new JSONObject().put("endpoint", A_ENDPOINT).put("token", "t1").put("vapidKey", "keyA")));
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            awaitPage(scenario, A);
            assertEquals(A_ENDPOINT, endpoint(plugin(scenario, "getSubscription", "{ endpointOnly: true }")));
            plugin(scenario, "unsubscribe", "{}");
            assertNull(endpoint(plugin(scenario, "getSubscription", "{ endpointOnly: true }")));
        }
    }

    private static String endpoint(JSONObject answer) throws Exception {
        JSONObject said = answer.getJSONObject("said");
        return said.isNull("subscription") ? null : said.getJSONObject("subscription").getString("endpoint");
    }
}
