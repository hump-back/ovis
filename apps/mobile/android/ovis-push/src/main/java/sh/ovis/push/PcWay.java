package sh.ovis.push;

/** The app's own way to a PC, for which no page has to be open: a build that has one has it as the class `NAME`, made with a Context. */
public interface PcWay {
    String NAME = "sh.ovis.app.OvisPcWay";

    boolean has(String serverId);

    /** Posts `body`, for so long at most: the status the PC answers with, 0 where it never heard of it, -1 where nobody knows. */
    int send(String serverId, String path, String body, int seconds);
}
