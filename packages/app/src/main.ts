import './tokens.css';
import './styles.css';
import { installBridge } from '@trip/test-bridge';
import { startShell } from './app.js';

const root = document.getElementById('app');
if (root) {
  const shell = startShell(root);
  // The test bridge (face B) exists only in test builds; production drops this branch and the
  // import. Its calls are the shell's own (residue C11-01, C11-07).
  if (__TRIP_TEST__) {
    installBridge(window, shell);
  }
}
