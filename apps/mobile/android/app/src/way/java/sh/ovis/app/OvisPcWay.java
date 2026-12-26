package sh.ovis.app;

import android.content.Context;
import sh.ovis.phone.Ways;
import sh.ovis.push.PcWay;

/** The answer from an alert goes over the same lines as the page's (OvisWays). */
public final class OvisPcWay implements PcWay {
    private final Ways ways;

    public OvisPcWay(Context context) {
        ways = OvisWays.of(context);
    }

    @Override
    public boolean has(String serverId) {
        return ways.has(serverId);
    }

    @Override
    public int send(String serverId, String path, String body, int seconds) {
        return (int) ways.send(serverId, path, body, seconds);
    }
}
