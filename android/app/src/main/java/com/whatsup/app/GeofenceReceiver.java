package com.whatsup.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import com.google.android.gms.location.Geofence;
import com.google.android.gms.location.GeofencingEvent;
import com.google.android.gms.location.LocationServices;

/**
 * The phone left the area where you went live on Nearby: tell the server, which
 * takes you offline (and tells you why), then stop watching. Uses the stored
 * login, like "Decline" on a call notification.
 */
public class GeofenceReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        GeofencingEvent event = GeofencingEvent.fromIntent(intent);
        if (event == null || event.hasError() || event.getGeofenceTransition() != Geofence.GEOFENCE_TRANSITION_EXIT) return;

        PendingResult pending = goAsync();
        new Thread(() -> {
            try {
                WhatsUpServer.post(context, "/api/nearby/left", null);
                LocationServices.getGeofencingClient(context).removeGeofences(GeofencePlugin.pendingIntent(context));
            } finally {
                pending.finish();
            }
        }).start();
    }
}
