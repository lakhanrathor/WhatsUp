package com.whatsup.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.android.gms.location.Geofence;
import com.google.android.gms.location.GeofencingRequest;
import com.google.android.gms.location.LocationServices;

/**
 * Nearby (v1.0.14+): Android watches the area where you went live and, when the
 * phone leaves it, GeofenceReceiver takes you offline, even with the app closed.
 * Android does the watching itself, so it costs very little battery.
 *
 * Shops ask for "Allow all the time" location (they stay live for hours with the
 * app closed); without it Android only notices leaving while the app is open,
 * which the app's own check-ins already cover.
 */
@CapacitorPlugin(
    name = "Geofence",
    permissions = {
        @Permission(alias = "location", strings = { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }),
        @Permission(alias = "background", strings = { Manifest.permission.ACCESS_BACKGROUND_LOCATION }),
    }
)
public class GeofencePlugin extends Plugin {

    static final String FENCE_ID = "nearby";

    /** { lat, lng, radius, background } */
    @PluginMethod
    public void add(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) {
            requestPermissionForAlias("location", call, "afterLocation");
            return;
        }
        afterLocation(call);
    }

    @PermissionCallback
    private void afterLocation(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) {
            call.reject("Location isn't allowed.");
            return;
        }
        // Android 10+: background location is a separate permission, asked only for shops.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                && call.getBoolean("background", false)
                && getPermissionState("background") != PermissionState.GRANTED) {
            requestPermissionForAlias("background", call, "afterBackground");
            return;
        }
        addFence(call);
    }

    @PermissionCallback
    private void afterBackground(PluginCall call) {
        addFence(call); // works while the app is open even if "all the time" was refused
    }

    @SuppressLint("MissingPermission") // checked in add()
    private void addFence(PluginCall call) {
        Double lat = call.getDouble("lat");
        Double lng = call.getDouble("lng");
        Integer radius = call.getInt("radius", 150);
        if (lat == null || lng == null || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
            call.reject("Missing location.");
            return;
        }
        Geofence fence = new Geofence.Builder()
            .setRequestId(FENCE_ID)
            .setCircularRegion(lat, lng, Math.max(100, Math.min(1000, radius)))
            .setExpirationDuration(Geofence.NEVER_EXPIRE)
            .setTransitionTypes(Geofence.GEOFENCE_TRANSITION_EXIT)
            .build();
        GeofencingRequest request = new GeofencingRequest.Builder()
            .setInitialTrigger(0) // only a real exit counts, not "you're outside right now"
            .addGeofence(fence)
            .build();
        LocationServices.getGeofencingClient(getContext())
            .addGeofences(request, pendingIntent(getContext()))
            .addOnSuccessListener(ignored -> call.resolve())
            .addOnFailureListener(error -> call.reject(error.getMessage() != null ? error.getMessage() : "Couldn't watch the area."));
    }

    @PluginMethod
    public void remove(PluginCall call) {
        LocationServices.getGeofencingClient(getContext())
            .removeGeofences(pendingIntent(getContext()))
            .addOnCompleteListener(ignored -> call.resolve());
    }

    static PendingIntent pendingIntent(Context context) {
        Intent intent = new Intent(context, GeofenceReceiver.class);
        // Location services fill in the event, so it must be mutable (Android 12+).
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0);
        return PendingIntent.getBroadcast(context, 0, intent, flags);
    }
}
