package sh.ovis.push;

import android.content.Context;
import android.content.Intent;
import android.util.Log;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import org.json.JSONException;

/** What the app says and asks of the pages that lead to a PC (PcSlots), as it keys its saved PCs. */
public final class AlertPages {
    private AlertPages() {}

    /** The pages that lead to the PC of a tapped alert; an alert shown before the app was updated names one. */
    public static List<String> of(Intent tap) {
        String[] pages = tap.getStringArrayExtra(OvisMessagingService.EXTRA_PAGES);
        if (pages != null) return Arrays.asList(pages);
        String origin = tap.getStringExtra(OvisMessagingService.EXTRA_ORIGIN);
        return origin == null ? Collections.emptyList() : Collections.singletonList(origin);
    }

    /** The person removed the saved PC `page`: it is no PC to open any more. `lastOfOrigin`: no other relay PC is saved there. */
    public static void forget(Context context, String page, boolean lastOfOrigin) {
        try {
            PushStore.forgetPage(context, page, lastOfOrigin);
        } catch (JSONException e) {
            Log.w("OvisPush", "a removed PC's push address stays");
        }
        OvisMessagingService.settleMoved(context);
    }
}
