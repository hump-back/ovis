package sh.ovis.push;

/** The app's activity, which knows its saved PCs, says whose page is loaded: OvisPushPlugin keeps that PC's endpoint. */
public interface PcPage {
    /** The saved PC (its key) whose own page the WebView shows now, or null for any other page. Asked on the UI thread. */
    String shownPc();
}
