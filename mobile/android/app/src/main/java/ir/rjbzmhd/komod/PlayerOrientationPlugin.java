package ir.rjbzmhd.komod;

import android.app.Activity;
import android.content.pm.ActivityInfo;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "PlayerOrientation")
public class PlayerOrientationPlugin extends Plugin {
    private Integer previousOrientation;

    @PluginMethod
    public void setLandscape(PluginCall call) {
        Activity activity = getActivity();
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled"));
        activity.runOnUiThread(() -> {
            if (enabled) {
                if (previousOrientation == null) previousOrientation = activity.getRequestedOrientation();
                activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
            } else if (previousOrientation != null) {
                activity.setRequestedOrientation(previousOrientation);
                previousOrientation = null;
            }
            call.resolve();
        });
    }
}
