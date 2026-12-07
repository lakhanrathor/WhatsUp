package com.whatsup.app;

import android.content.Context;
import android.content.Intent;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.HashMap;
import java.util.Map;

/**
 * Bridge between the native incoming-call notification and the web app:
 * - "callAction" event / getPending(): the user tapped Answer (or the call) on the notification
 * - stopRinging(): the call was answered, declined or ended inside the app
 * - setAuth() / clearAuth(): the login the Decline button uses when the app is closed
 * - showMessage(): a message arrived while the app is open; show it in the notification bar
 */
@CapacitorPlugin(name = "CallActions")
public class CallActionsPlugin extends Plugin {

    static final String PREFS = "whatsup_calls";
    static final String PREF_TOKEN = "token";
    static final String PREF_ORIGIN = "origin";

    private static CallActionsPlugin instance;
    /** An action that arrived before the web app was listening (cold start from the notification). */
    private static JSObject pending;

    @Override
    public void load() {
        instance = this;
    }

    /** From MainActivity: a launch or new intent that may carry a notification action. */
    static void handleIntent(Intent intent) {
        if (intent == null || intent.getStringExtra(IncomingCall.EXTRA_ACTION) == null) return;
        JSObject data = new JSObject();
        data.put("action", intent.getStringExtra(IncomingCall.EXTRA_ACTION));
        data.put("callId", intent.getStringExtra(IncomingCall.EXTRA_CALL_ID));
        data.put("chatId", intent.getStringExtra(IncomingCall.EXTRA_CHAT_ID));
        data.put("threadId", intent.getStringExtra(IncomingCall.EXTRA_THREAD_ID));
        intent.removeExtra(IncomingCall.EXTRA_ACTION); // don't replay it on rotation
        // Retained events reach a listener added later, so only fall back to `pending` with no plugin yet.
        if (instance != null) instance.notifyListeners("callAction", data, true);
        else pending = data;
    }

    /** Present from v1.0.6: this install shows message notifications itself and reports delivery. */
    @PluginMethod
    public void nativeMessages(PluginCall call) {
        call.resolve();
    }

    /** v1.0.9+: the open app posts a new message to the notification bar; resolves {shown}. */
    @PluginMethod
    public void showMessage(PluginCall call) {
        Map<String, String> data = new HashMap<>();
        for (String key : new String[] { "type", "chatId", "threadId", "title", "body", "tag" }) {
            String value = call.getString(key);
            if (value != null) data.put(key, value);
        }
        if (data.get("chatId") == null) {
            call.reject("chatId required");
            return;
        }
        JSObject result = new JSObject();
        result.put("shown", MessageNotification.show(getContext(), data));
        call.resolve(result);
    }

    @PluginMethod
    public void getPending(PluginCall call) {
        JSObject result = pending != null ? pending : new JSObject();
        pending = null;
        call.resolve(result);
    }

    @PluginMethod
    public void stopRinging(PluginCall call) {
        String callId = call.getString("callId");
        IncomingCall.markHandled(callId);
        IncomingCall.cancel(getContext(), callId);
        call.resolve();
    }

    @PluginMethod
    public void setAuth(PluginCall call) {
        getContext()
            .getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putString(PREF_TOKEN, call.getString("token"))
            .putString(PREF_ORIGIN, call.getString("origin"))
            .apply();
        call.resolve();
    }

    @PluginMethod
    public void clearAuth(PluginCall call) {
        getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply();
        call.resolve();
    }
}
