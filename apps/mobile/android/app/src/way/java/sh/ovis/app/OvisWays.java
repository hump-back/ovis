package sh.ovis.app;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import java.net.Inet4Address;
import java.util.TreeSet;
import sh.ovis.phone.Listener;
import sh.ovis.phone.Ways;

/** The lines of this process to its PCs (next/connection/phone), whether a page or an alert needs one first. */
final class OvisWays {
    private static Ways ways;
    private static int screens;
    /** Hears of every change, on a thread of its own; the page's plugin. */
    static volatile Listener page;

    private OvisWays() {}

    static synchronized Ways of(Context context) {
        if (ways != null) return ways;
        Context app = context.getApplicationContext();
        Ways made = new Ways(app.getNoBackupFilesDir().getPath(), BuildConfig.APP_ORIGIN, (pc) -> {
            Listener to = page;
            if (to != null) to.changed(pc);
        });
        made.awake(screens > 0);
        app.getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(new ConnectivityManager.NetworkCallback() {
            private String over, link, last;

            // each of these comes right after it was registered too
            @Override
            public void onAvailable(Network network) {
                over = link = null;
            }

            // a VPN stays the same network while what is below it is another one
            @Override
            public void onCapabilitiesChanged(Network network, NetworkCapabilities now) {
                StringBuilder all = new StringBuilder();
                for (int each : new int[] { NetworkCapabilities.TRANSPORT_WIFI, NetworkCapabilities.TRANSPORT_CELLULAR, NetworkCapabilities.TRANSPORT_ETHERNET }) if (now.hasTransport(each)) all.append(each).append(' ');
                over = all.toString();
                look();
            }

            // also where the phone gets another address in the network it is in
            @Override
            public void onLinkPropertiesChanged(Network network, LinkProperties now) {
                TreeSet<String> addresses = new TreeSet<>();
                for (LinkAddress each : now.getLinkAddresses()) if (each.getAddress() instanceof Inet4Address) addresses.add(each.toString());
                link = network + " " + now.getInterfaceName() + " " + addresses;
                look();
            }

            @Override
            public void onLost(Network network) {
                last = "none";
            }

            private void look() {
                if (over == null || link == null) return;
                String here = over + link, before = last;
                last = here;
                if (before != null && !before.equals(here)) made.network();
            }
        });
        return ways = made;
    }

    /** The page that wanted the lines is gone. */
    static synchronized void left() {
        if (ways != null) ways.closeAll();
    }

    /** A screen of the app came or went: one that replaces another comes before that one goes. */
    static synchronized void screen(boolean comes) {
        screens += comes ? 1 : -1;
        if (ways != null) ways.awake(screens > 0);
    }
}
