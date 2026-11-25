package app.appforge.client;

import android.webkit.CookieManager;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    // The WebView keeps new cookies in memory and writes them to disk only now and then. Write them whenever the app
    // goes to the background, so the AppForge sign-in survives the app being closed right after signing in.
    @Override
    public void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }
}
