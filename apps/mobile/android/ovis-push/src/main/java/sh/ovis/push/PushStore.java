package sh.ovis.push;

import android.content.Context;
import android.content.SharedPreferences;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.Collections;
import java.util.List;
import java.util.Objects;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * This phone's push keys and the relay endpoint each PC was given (PcSlots), in the app's private
 * preferences. An endpoint is kept with the FCM token and PC key it was made for: a new token or
 * key means a new endpoint, which the PC gets at its next subscribe.
 */
final class PushStore {
    private static final String PREFS = "ovis_push";

    /** the account's relay endpoint, the FCM token behind it and the key the relay pinned it to */
    static final class Endpoint {
        final String endpoint;
        final String token;
        final String vapidKey;

        Endpoint(String endpoint, String token, String vapidKey) {
            this.endpoint = endpoint;
            this.token = token;
            this.vapidKey = vapidKey;
        }
    }

    private PushStore() {}

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** Receiving a notification never creates or replaces keys. */
    static synchronized PushKeys read(Context context) throws GeneralSecurityException {
        PushKeys keys = read(prefs(context));
        if (keys == null) throw new GeneralSecurityException("push keys are missing");
        return keys;
    }

    /** The keys as stored, or null when there are none; never creates or replaces them. */
    static synchronized PushKeys stored(Context context) throws GeneralSecurityException {
        return read(prefs(context));
    }

    static PushKeys read(SharedPreferences prefs) throws GeneralSecurityException {
        try {
            return PushKeys.decode(prefs.getString("private", null), prefs.getString("public", null),
                prefs.getString("auth", null));
        } catch (ClassCastException damaged) {
            throw new PushKeys.Damaged();
        }
    }

    /** Only app subscription setup repairs a damaged store. Endpoints stay for key replacement. */
    static synchronized PushKeys keys(Context context) throws GeneralSecurityException {
        return getOrCreate(prefs(context));
    }

    static synchronized PushKeys getOrCreate(SharedPreferences prefs) throws GeneralSecurityException {
        try {
            PushKeys keys = read(prefs);
            if (keys != null) return keys;
        } catch (PushKeys.Damaged damaged) {
            // Replace all three fields together; each PC receives the new p256dh and auth on its next app load.
        }
        PushKeys keys = PushKeys.generate();
        Base64.Encoder encoder = Base64.getEncoder();
        boolean saved = prefs.edit()
            .putString("private", encoder.encodeToString(keys.privateScalar))
            .putString("public", encoder.encodeToString(keys.publicPoint))
            .putString("auth", encoder.encodeToString(keys.auth))
            .commit();
        if (!saved) {
            // commit() has already updated memory even when the disk write fails.
            prefs.edit().remove("private").remove("public").remove("auth").apply();
            throw new GeneralSecurityException("could not save push keys");
        }
        return keys;
    }

    /** The endpoint of the PC `page` leads to, or null. */
    static synchronized PcSlots.Slot slotAt(Context context, String page) {
        return page == null ? null : slots(prefs(context)).at(page);
    }

    /** What is held for the PC `page` leads to, also from before the slots (PcSlots.held), or null. */
    static synchronized PcSlots.Slot heldAt(Context context, String page) {
        return page == null ? null : slots(prefs(context)).held(page);
    }

    /** The endpoint of the PC with this key, for `page`, or null. */
    static synchronized PcSlots.Slot slotOf(Context context, String vapidKey, String page) {
        return slots(prefs(context)).of(vapidKey, page);
    }

    /** The pages of the PC an alert sent to `endpoint` came from, the last used first; none for an address this phone does not know. */
    static synchronized List<String> pagesOf(Context context, String endpoint) {
        PcSlots.Slot sender = slots(prefs(context)).sender(endpoint);
        return sender == null ? Collections.emptyList() : sender.pages;
    }

    static synchronized PcSlots.Slot saveSlot(Context context, String page, String endpoint, String token, String vapidKey, long now, boolean one) throws JSONException {
        return saveSlot(prefs(context), page, endpoint, token, vapidKey, now, one);
    }

    static PcSlots.Slot saveSlot(SharedPreferences prefs, String page, String endpoint, String token, String vapidKey, long now, boolean one) throws JSONException {
        PcSlots all = slots(prefs);
        PcSlots.Slot saved = all.save(vapidKey, page, endpoint, token, now, one);
        prefs.edit().putString("pcs", all.write()).remove("endpoints").apply();
        return saved;
    }

    static synchronized void forget(Context context, String page) throws JSONException {
        forget(prefs(context), page);
    }

    static void forget(SharedPreferences prefs, String page) throws JSONException {
        PcSlots all = slots(prefs);
        all.remove(page);
        prefs.edit().putString("pcs", all.write()).remove("endpoints").apply();
    }

    /** The person removed the saved PC `page` (PcSlots.forget). */
    static synchronized void forgetPage(Context context, String page, boolean lastOfOrigin) throws JSONException {
        forgetPage(prefs(context), page, lastOfOrigin);
    }

    static void forgetPage(SharedPreferences prefs, String page, boolean lastOfOrigin) throws JSONException {
        PcSlots all = slots(prefs);
        all.forget(page, lastOfOrigin);
        prefs.edit().putString("pcs", all.write()).remove("endpoints").apply();
    }

    /** FCM gave this phone another token (OvisMessagingService.onNewToken). */
    static synchronized void saveToken(Context context, String token) {
        saveToken(prefs(context), token);
    }

    /** The token as this app last heard of it, or null. */
    static synchronized String token(Context context) {
        return prefs(context).getString("token", null);
    }

    /** A page's subscribe asked FCM for the token when `known` was the last one heard of; one that came since is newer, and stays. */
    static synchronized void learnToken(Context context, String known, String token) {
        learnToken(prefs(context), known, token);
    }

    static void learnToken(SharedPreferences prefs, String known, String token) {
        if (Objects.equals(known, prefs.getString("token", null))) saveToken(prefs, token);
    }

    static void saveToken(SharedPreferences prefs, String token) {
        prefs.edit().putString("token", token).apply();
    }

    /** Whether nothing arrives at `slot`'s endpoint any more, as FCM replaced the token it was made for. */
    static synchronized boolean dead(Context context, PcSlots.Slot slot) {
        return dead(prefs(context), slot);
    }

    static boolean dead(SharedPreferences prefs, PcSlots.Slot slot) {
        String token = prefs.getString("token", null);
        return token != null && !token.equals(slot.token);
    }

    /** Whether some PC has only such an endpoint, until it is opened. */
    static synchronized boolean anyDead(Context context) {
        return anyDead(prefs(context));
    }

    static boolean anyDead(SharedPreferences prefs) {
        String token = prefs.getString("token", null);
        return token != null && slots(prefs).stale(token);
    }

    /** What an app from before the slots kept ("endpoints") is read as slots until the next save writes them. */
    static PcSlots slots(SharedPreferences prefs) {
        String stored = prefs.getString("pcs", null);
        return stored != null ? PcSlots.read(stored) : PcSlots.migrate(prefs.getString("endpoints", null));
    }

    /**
     * The random value this app's own alert taps carry (AlertProof.EXTRA), made once
     * and kept only here: MainActivity is exported, so any app can send it an alert's intent, but
     * none can read this one's preferences or the extras of its notifications' PendingIntents.
     */
    static synchronized String alertProof(Context context) {
        return alertProof(prefs(context));
    }

    static synchronized String alertProof(SharedPreferences prefs) {
        String proof = prefs.getString("alert_proof", null);
        if (proof != null) return proof;
        byte[] random = new byte[32];
        new SecureRandom().nextBytes(random);
        proof = Base64.getUrlEncoder().withoutPadding().encodeToString(random);
        prefs.edit().putString("alert_proof", proof).commit();
        return proof;
    }

    /** Whether `proof` is alertProof, compared in constant time; false while no alert has made one. */
    static synchronized boolean provesAlert(Context context, String proof) {
        return provesAlert(prefs(context), proof);
    }

    static synchronized boolean provesAlert(SharedPreferences prefs, String proof) {
        String kept = prefs.getString("alert_proof", null);
        return kept != null && proof != null
            && MessageDigest.isEqual(kept.getBytes(StandardCharsets.UTF_8), proof.getBytes(StandardCharsets.UTF_8));
    }

    /** The account's doorbell (OvisPushPlugin.subscribeAccount): its endpoint, in a slot apart from every PC's. */
    static synchronized Endpoint accountEndpoint(Context context) {
        return accountEndpoint(prefs(context));
    }

    static Endpoint accountEndpoint(SharedPreferences prefs) {
        String saved = prefs.getString("account_endpoint", null);
        if (saved == null) return null;
        try {
            JSONObject entry = new JSONObject(saved);
            return new Endpoint(entry.optString("endpoint"), entry.optString("token"), entry.optString("vapidKey"));
        } catch (JSONException damaged) {
            return null;
        }
    }

    static synchronized void saveAccountEndpoint(Context context, String endpoint, String token, String vapidKey) throws JSONException {
        saveAccountEndpoint(prefs(context), endpoint, token, vapidKey);
    }

    static void saveAccountEndpoint(SharedPreferences prefs, String endpoint, String token, String vapidKey) throws JSONException {
        String entry = new JSONObject().put("endpoint", endpoint).put("token", token).put("vapidKey", vapidKey).toString();
        prefs.edit().putString("account_endpoint", entry).apply();
    }

    static synchronized void forgetAccount(Context context) {
        forgetAccount(prefs(context));
    }

    static void forgetAccount(SharedPreferences prefs) {
        prefs.edit().remove("account_endpoint").apply();
    }
}
