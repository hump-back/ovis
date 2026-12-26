package sh.ovis.app;

import com.getcapacitor.Plugin;
import java.util.Collections;
import java.util.List;

/** What only some builds of the app have. */
final class ThisBuild {
    private ThisBuild() {}

    static List<Class<? extends Plugin>> plugins() {
        try {
            return Collections.singletonList(Class.forName("sh.ovis.app.OvisWayPlugin").asSubclass(Plugin.class));
        } catch (ClassNotFoundException without) {
            return Collections.emptyList(); // no way to a PC from any network (src/way)
        }
    }
}
