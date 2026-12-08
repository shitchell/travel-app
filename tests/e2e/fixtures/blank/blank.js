// The blank page's script (residue R4-01): installs the test bridge stub and registers the
// page's service worker, so each world verb has something to act on.
import { installBridge } from '/bridge.js';

installBridge(window);
void navigator.serviceWorker.register('/sw.js');
