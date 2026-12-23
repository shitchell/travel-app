import './tokens.css';
import './styles.css';
import { fakeGeolocation, installBridge } from '@trip/test-bridge';
import { startShell } from './app.js';

const root = document.getElementById('app');
if (root) {
  // Test builds read a fake geolocation the bridge drives (chunk 45 S7); production reads the
  // browser's, and drops this branch and the import. The device suite's test build
  // (`TRIP_REAL_GEO=1`) reads the browser's too, so `adb emu geo fix` reaches the app.
  const geo = __TRIP_TEST__ && !__TRIP_REAL_GEO__ ? fakeGeolocation() : undefined;
  const shell = startShell(root, geo === undefined ? {} : { location: geo });
  // The test bridge (face B) exists only in test builds; production drops this branch and the
  // import. Its calls are the shell's own (residue C11-01, C11-07).
  if (__TRIP_TEST__) {
    installBridge(window, shell, geo);
  }
}
