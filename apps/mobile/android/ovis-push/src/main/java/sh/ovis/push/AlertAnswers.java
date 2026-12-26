package sh.ovis.push;

import android.app.KeyguardManager;
import android.app.Notification;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;
import android.service.notification.StatusBarNotification;
import android.text.StaticLayout;
import android.text.TextPaint;
import android.util.DisplayMetrics;
import android.util.TypedValue;
import androidx.core.app.NotificationCompat;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Buttons that answer a PC's question from its alert, as in a browser (apps/web/public/sw.js answerButtons), where the app
 * has a way to that PC that needs no page (PcWay). The PC takes an answer only while it still asks just that. A phone that
 * is locked is unlocked first: an answer may allow a command.
 */
public final class AlertAnswers extends BroadcastReceiver {
    private static final String SERVER = "sh.ovis.push.server_id", TAG = "sh.ovis.push.tag", ANSWER = "sh.ovis.push.answer", PRESSED = "sh.ovis.push.pressed";
    private static final int MOST = 2;
    /** Android ends the app that a press keeps busy for ten seconds: so long it waits for the phone to be unlocked, and for the PC. */
    private static final int UNLOCKS_MS = 2_000, SECONDS = 6;
    /** An opened alert with buttons shows nine rows (Android 11) or ten (17), or fewer where the letters are large. */
    private static final int MOST_ROWS = 8, MOST_DP = 170;
    /** The panel of a tablet is as wide as a phone; and what stands beside the text of an alert that is opened, and of one that is not, with some to spare. */
    private static final int PHONE_DP = 411, BESIDE_DP = 135, BESIDE_ONE_DP = 175;
    private static final Pattern RELAY_PC = Pattern.compile("/s/([0-9a-f]{32})/");
    /** The alerts that were answered here: of two presses the first one counts. */
    private static final Set<String> answered = Collections.synchronizedSet(new HashSet<>());
    /** Null until it was looked for. */
    static volatile PcWay way;

    private static final PcWay NONE = new PcWay() {
        @Override
        public boolean has(String serverId) {
            return false;
        }

        @Override
        public int send(String serverId, String path, String body, int seconds) {
            return 0;
        }
    };

    private static synchronized PcWay way(Context context) {
        if (way != null) return way;
        try {
            return way = (PcWay) Class.forName(PcWay.NAME).getConstructor(Context.class).newInstance(context.getApplicationContext());
        } catch (ReflectiveOperationException | LinkageError none) {
            return way = NONE;
        }
    }

    /** The relay ID of the PC that these pages lead to, or null. What an alert itself says of that is only its word. */
    static String serverOf(List<String> pages) {
        for (String page : pages) {
            Matcher named = RELAY_PC.matcher(page);
            if (named.find()) return named.group(1);
        }
        return null;
    }

    /** Puts the buttons on the alert that is shown under `tag` as `id`. */
    static void offer(Context context, JSONObject alert, String tag, String id, NotificationCompat.Builder shown) {
        String pane = ShownAlerts.field(alert, "pane_id"), prompt = ShownAlerts.field(alert, "prompt_id"), machine = ShownAlerts.field(alert, "machine_id");
        JSONArray answers = alert == null ? null : alert.optJSONArray("actions");
        if (pane == null || prompt == null || answers == null || (machine != null && !machine.equals("local"))) return;
        String server = serverOf(PushStore.pagesOf(context, ShownAlerts.field(alert, "endpoint"))), text = ShownAlerts.field(alert, "body");
        if (server == null || text == null || !way(context).has(server)) return;
        String[] lines = text.split("\n");
        int allows = alert.optInt("allows");
        String allowed = String.join("\n", Arrays.copyOf(lines, Math.max(0, Math.min(allows, lines.length))));
        if (allows < 1 || rows(context, allowed, BESIDE_DP) == 0) return;
        for (int i = 0; i < Math.min(answers.length(), MOST); i++) {
            JSONObject answer = answers.optJSONObject(i);
            String label = ShownAlerts.field(answer, "label");
            int option = answer == null ? -1 : answer.optInt("option_index", -1);
            if (label == null || option < 0) continue;
            String body;
            try {
                body = new JSONObject().put("pane_id", pane).put("prompt_id", prompt).put("option_index", option).toString();
            } catch (JSONException never) {
                return;
            }
            // Android tells PendingIntents apart by their data, never by their extras (OvisMessagingService.show): with the
            // alert's own id in it, a press that waits for the phone's PIN stays about the question that was pressed
            Intent press = new Intent(context, AlertAnswers.class).setData(Uri.fromParts("ovis-answer", tag, i + " " + id))
                .putExtra(SERVER, server).putExtra(TAG, tag).putExtra(PRESSED, id).putExtra(ANSWER, body);
            shown.addAction(new NotificationCompat.Action.Builder(0, label, PendingIntent.getBroadcast(context, 0, press, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT))
                .setAuthenticationRequired(true).setAllowGeneratedReplies(false).build());
        }
        // until it is opened it shows one
        if (rows(context, allowed, BESIDE_ONE_DP) != 1) shown.setSubText(context.getString(R.string.ovis_push_answer_more));
    }

    /** The rows that `text` takes with `beside` it. 0 where Android would cut it off in an alert that is opened, which it does without a sign. */
    static int rows(Context context, String text, int beside) {
        DisplayMetrics screen = context.getResources().getDisplayMetrics();
        TextPaint letters = new TextPaint();
        letters.setTextSize(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 14, screen));
        int wide = Math.round((Math.min(context.getResources().getConfiguration().smallestScreenWidthDp, PHONE_DP) - beside) * screen.density);
        StaticLayout all = StaticLayout.Builder.obtain(text, 0, text.length(), letters, wide).build();
        return all.getLineCount() <= MOST_ROWS && all.getHeight() <= MOST_DP * screen.density ? all.getLineCount() : 0;
    }

    /** Android asks for the PIN by itself from 12 on, and says for a moment after it that the phone is still locked. */
    private static boolean unlocked(Context context) {
        KeyguardManager lock = context.getSystemService(KeyguardManager.class);
        if (Build.VERSION.SDK_INT < 31) return !lock.isKeyguardLocked();
        for (long end = SystemClock.uptimeMillis() + UNLOCKS_MS; lock.isDeviceLocked(); SystemClock.sleep(50)) {
            if (SystemClock.uptimeMillis() > end) return false;
        }
        return true;
    }

    @Override
    public void onReceive(Context context, Intent press) {
        PendingResult held = goAsync();
        new Thread(() -> {
            try {
                answer(context, press);
            } finally {
                held.finish();
            }
        }, "ovis-answer").start();
    }

    private static void answer(Context context, Intent press) {
        boolean unlocked = unlocked(context);
        String tag = press.getStringExtra(TAG);
        StatusBarNotification up = ShownAlerts.under(context, tag);
        // another question may have come meanwhile, which nobody has pressed
        if (up == null || !ShownAlerts.idOf(up.getNotification()).equals(press.getStringExtra(PRESSED))) return;
        Notification alert = up.getNotification();
        if (!unlocked) {
            ShownAlerts.hint(context, tag, alert, R.string.ovis_push_answer_locked);
            return;
        }
        if (!answered.add(ShownAlerts.idOf(alert))) return;
        ShownAlerts.say(context, tag, alert, R.string.ovis_push_answer_sending, true);
        int status = way(context).send(press.getStringExtra(SERVER), "/api/pane/prompt/answer", press.getStringExtra(ANSWER), SECONDS);
        if (status / 100 == 2) ShownAlerts.close(context, tag, alert);
        else ShownAlerts.sayLast(context, tag, alert, status == 409 ? R.string.ovis_push_answer_gone : status == 403 ? R.string.ovis_push_answer_refused : status == 0 ? R.string.ovis_push_answer_unsent : R.string.ovis_push_answer_unsure);
    }
}
