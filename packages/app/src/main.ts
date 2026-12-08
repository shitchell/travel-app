import './styles.css';
import { installBridge } from '@trip/test-bridge';
import { mountApp } from './app.js';

const root = document.getElementById('app');
if (root) {
  mountApp(root);
}

// The test bridge (face B) exists only in test builds; production drops this branch and the import.
if (__TRIP_TEST__) {
  installBridge(window);
}
