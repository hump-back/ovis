package sh.ovis.app;

import static org.junit.Assert.*;
import static org.junit.Assume.assumeFalse;

import android.Manifest;
import android.app.Notification;
import android.content.Context;
import android.os.Build;
import android.os.SystemClock;
import android.service.notification.StatusBarNotification;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import sh.ovis.push.PcWay;
import sh.ovis.push.PushPhone;

/** The buttons on a PC's alert: where they are, what a press sends to which PC, and what the alert says then. */
@RunWith(AndroidJUnit4.class)
public class AnswersOnThePhoneTest {
    private static final String A_ID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", B_ID = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", C_ID = "cccccccccccccccccccccccccccccccc";
    private Context context;
    /** What the PCs were sent. */
    private final List<String> sent = new CopyOnWriteArrayList<>();
    private volatile int says = 200;
    /** The PC answers once this is open. */
    private volatile CountDownLatch answers = new CountDownLatch(0);

    @Before
    public void threePcs() throws Exception {
        context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        if (Build.VERSION.SDK_INT >= 33) {
            InstrumentationRegistry.getInstrumentation().getUiAutomation().grantRuntimePermission(context.getPackageName(), Manifest.permission.POST_NOTIFICATIONS);
        }
        // a phone that is locked asks for that first
        InstrumentationRegistry.getInstrumentation().getUiAutomation().executeShellCommand("wm dismiss-keyguard").close();
        PushPhone.reset(context);
        for (String id : new String[] { A_ID, B_ID, C_ID }) PushPhone.subscribed(context, BuildConfig.APP_ORIGIN + "/s/" + id + "/", "key" + id, "https://push.ovis.sh/v1/push/" + id, "t1");
        PushPhone.way(new PcWay() {
            @Override
            public boolean has(String serverId) {
                return !serverId.equals(C_ID);
            }

            @Override
            public int send(String serverId, String path, String body, int seconds) {
                sent.add(serverId + " " + path + " " + body);
                try {
                    answers.await(10, TimeUnit.SECONDS);
                } catch (InterruptedException e) {
                    throw new AssertionError(e);
                }
                return says;
            }
        });
    }

    @After
    public void clean() {
        PushPhone.way(null);
        PushPhone.reset(context);
    }

    private static JSONObject question(String from, String prompt) throws Exception {
        return new JSONObject().put("title", "checkout").put("body", "Run echo " + prompt + "?").put("tag", from).put("pane_id", "w1:p1").put("kind", "input").put("machine_id", "local")
            .put("endpoint", "https://push.ovis.sh/v1/push/" + from).put("server_id", from).put("prompt_id", prompt).put("allows", 1)
            .put("actions", new JSONArray().put(new JSONObject().put("option_index", 0).put("label", "Yes")).put(new JSONObject().put("option_index", 2).put("label", "No")));
    }

    /** Android drops what an app says more than five times a second. */
    private void arrives(JSONObject alert) throws Exception {
        SystemClock.sleep(400);
        PushPhone.arrives(context, alert, 0);
    }

    private static String text(Notification alert) {
        return String.valueOf(alert.extras.getCharSequence(Notification.EXTRA_TEXT));
    }

    private static boolean isSilent(Notification alert) {
        return (alert.flags & Notification.FLAG_ONLY_ALERT_ONCE) != 0;
    }

    /** The alert under `tag`, once it says `text`: the system lists the one before it for a moment longer. */
    private Notification alert(String tag, String text) throws Exception {
        for (long end = SystemClock.uptimeMillis() + 10_000; ; SystemClock.sleep(50)) {
            StatusBarNotification up = PushPhone.up(context, 1).get(tag);
            if (up != null && text(up.getNotification()).equals(text)) return up.getNotification();
            if (SystemClock.uptimeMillis() > end) throw new AssertionError("It says " + (up == null ? null : text(up.getNotification())) + ", not " + text);
        }
    }

    private Notification asks(String tag, String prompt) throws Exception {
        return alert(tag, "Run echo " + prompt + "?");
    }

    private Notification says(String tag, int text) throws Exception {
        return alert(tag, context.getString(text));
    }

    @Test
    public void aPressAnswersThatPcOnceAndTheAlertGoes() throws Exception {
        arrives(question(A_ID, "p1"));
        Notification alert = asks(A_ID, "p1");
        assertEquals("Yes", String.valueOf(alert.actions[0].title));
        assertNull(alert.extras.getCharSequence(Notification.EXTRA_SUB_TEXT));
        assertEquals("No", String.valueOf(alert.actions[1].title));
        if (Build.VERSION.SDK_INT >= 31) assertTrue(alert.actions[0].isAuthenticationRequired() && alert.actions[1].isAuthenticationRequired());
        answers = new CountDownLatch(1);
        alert.actions[1].actionIntent.send();
        Notification sending = says(A_ID, sh.ovis.push.R.string.ovis_push_answer_sending);
        assertNull(sending.actions);
        assertTrue("makes a sound", isSilent(sending));
        alert.actions[0].actionIntent.send();
        SystemClock.sleep(1000);
        answers.countDown();
        assertEquals(0, PushPhone.up(context, 0).size());
        assertEquals("[" + A_ID + " /api/pane/prompt/answer {\"pane_id\":\"w1:p1\",\"prompt_id\":\"p1\",\"option_index\":2}]", sent.toString());
    }

    @Test
    public void whatDoesNotFitIsSaidOrHasNoButtons() throws Exception {
        String more = context.getString(sh.ovis.push.R.string.ovis_push_answer_more), line = "npm run build && ";
        // two rows, one long row, and a short one over the rest of the question
        for (String body : new String[] { "cd web\nnpm test\nBash command", line + line + line + line + "npm test\nBash command" }) {
            arrives(question(A_ID, "p1").put("body", body).put("allows", body.startsWith("cd") ? 2 : 1));
            Notification alert = alert(A_ID, body);
            assertEquals(more, String.valueOf(alert.extras.getCharSequence(Notification.EXTRA_SUB_TEXT)));
            assertEquals(2, alert.actions.length);
        }
        arrives(question(A_ID, "p2").put("body", "npm test\nRuns the tests\nBash command\nDo you want to proceed?"));
        assertNull(alert(A_ID, "npm test\nRuns the tests\nBash command\nDo you want to proceed?").extras.getCharSequence(Notification.EXTRA_SUB_TEXT));
        // Android shows ten rows at most, and does not say that there are more
        String ten = String.join("\n", Collections.nCopies(10, "touch it")), wide = String.join("", Collections.nCopies(24, line));
        arrives(question(A_ID, "p3").put("body", ten).put("allows", 10));
        assertNull(alert(A_ID, ten).actions);
        arrives(question(A_ID, "p4").put("body", wide));
        assertNull(alert(A_ID, wide).actions);
        // a PC that does not say
        JSONObject unsaid = question(A_ID, "p5");
        unsaid.remove("allows");
        arrives(unsaid);
        assertNull(asks(A_ID, "p5").actions);
    }

    @Test
    public void whatDidNotArriveIsSaidAndTheTapStays() throws Exception {
        int[][] all = { { 409, sh.ovis.push.R.string.ovis_push_answer_gone }, { -1, sh.ovis.push.R.string.ovis_push_answer_unsure }, { 0, sh.ovis.push.R.string.ovis_push_answer_unsent }, { 403, sh.ovis.push.R.string.ovis_push_answer_refused }, { 500, sh.ovis.push.R.string.ovis_push_answer_unsure } };
        for (int[] one : all) {
            says = one[0];
            arrives(question(A_ID, "p" + one[0]));
            Notification alert = asks(A_ID, "p" + one[0]);
            alert.actions[0].actionIntent.send();
            Notification after = says(A_ID, one[1]);
            assertNull(after.actions);
            assertFalse("nobody hears of it", isSilent(after));
            assertEquals(alert.contentIntent, after.contentIntent);
        }
    }

    @Test
    public void aQuestionThatCameMeanwhileStays() throws Exception {
        answers = new CountDownLatch(1);
        arrives(question(A_ID, "p1"));
        asks(A_ID, "p1").actions[0].actionIntent.send();
        says(A_ID, sh.ovis.push.R.string.ovis_push_answer_sending);
        arrives(question(A_ID, "p2"));
        asks(A_ID, "p2");
        answers.countDown();
        SystemClock.sleep(1000);
        assertEquals(2, asks(A_ID, "p2").actions.length);
    }

    /** As with a phone that asks for the PIN first: the press comes after another question has taken the place of the one that was pressed. */
    @Test
    public void aPressNeverAnswersAnotherQuestion() throws Exception {
        arrives(question(A_ID, "p1"));
        Notification first = asks(A_ID, "p1");
        arrives(question(A_ID, "p2"));
        asks(A_ID, "p2");
        first.actions[0].actionIntent.send();
        JSONObject bare = question(A_ID, "p3");
        bare.remove("actions");
        SystemClock.sleep(1000);
        assertEquals(2, asks(A_ID, "p2").actions.length);
        arrives(bare);
        asks(A_ID, "p3");
        first.actions[1].actionIntent.send();
        SystemClock.sleep(1000);
        asks(A_ID, "p3");
        // the very same dialog, asked again or by another PC under the same name
        arrives(question(A_ID, "p1"));
        asks(A_ID, "p1");
        first.actions[0].actionIntent.send();
        SystemClock.sleep(1000);
        assertEquals(2, asks(A_ID, "p1").actions.length);
        assertEquals("[]", sent.toString());
    }

    @Test
    public void noButtonsWhereNoAnswerCouldGo() throws Exception {
        // no way to this one
        arrives(question(C_ID, "p1"));
        assertNull(asks(C_ID, "p1").actions);
        PushPhone.reset(context);
        // a PC behind that one, one that names no prompt, and one that this phone does not know
        PushPhone.subscribed(context, BuildConfig.APP_ORIGIN + "/s/" + A_ID + "/", "keyA", "https://push.ovis.sh/v1/push/" + A_ID, "t1");
        JSONObject unnamed = question(A_ID, "p3");
        unnamed.remove("prompt_id");
        arrives(question(A_ID, "p2").put("machine_id", "m1"));
        assertNull(asks(A_ID, "p2").actions);
        arrives(unnamed);
        assertNull(asks(A_ID, "p3").actions);
        arrives(question(A_ID, "p4").put("endpoint", "https://push.ovis.sh/v1/push/x"));
        assertNull(asks(A_ID, "p4").actions);
    }

    @Test
    public void anAlertThatNamesAnotherPcAnswersItsOwn() throws Exception {
        arrives(question(A_ID, "p1").put("server_id", B_ID));
        asks(A_ID, "p1").actions[0].actionIntent.send();
        assertEquals(0, PushPhone.up(context, 0).size());
        assertTrue(sent.toString(), sent.size() == 1 && sent.get(0).startsWith(A_ID));
    }

    @Test
    public void aBuildWithTheTunnelHasTheWayThatTheAlertsLookFor() throws Exception {
        assumeFalse(ThisBuild.plugins().isEmpty());
        assertTrue(PcWay.class.isInstance(Class.forName(PcWay.NAME).getConstructor(Context.class).newInstance(context)));
    }
}
