import { render } from 'preact';
import 'remixicon/fonts/remixicon.css';
import './styles.css';
import { App } from './App.jsx';

render(<App />, document.getElementById('app'));

function monitorUpdates(registration) {
  function showUpdate() {
    if (registration.waiting && navigator.serviceWorker.controller) {
      document.documentElement.dataset.updateReady = 'true';
    }
  }

  function watchInstallation() {
    registration.installing?.addEventListener('statechange', showUpdate);
    showUpdate();
  }

  let checking = false;
  async function checkForUpdate() {
    if (checking || document.visibilityState !== 'visible' || registration.installing) return;
    checking = true;
    try {
      await registration.update();
    } catch {
      // 2026-12-26: The installed shell remains usable offline. Retry on reconnect or resume.
    } finally {
      checking = false;
      showUpdate();
    }
  }

  registration.addEventListener('updatefound', watchInstallation);
  watchInstallation();
  document.addEventListener('visibilitychange', checkForUpdate);
  window.addEventListener('online', checkForUpdate);
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) checkForUpdate();
  });
  if (registration.active) checkForUpdate();
}

if (import.meta.env.PROD && 'serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register(new URL('sw.js', document.baseURI), { updateViaCache: 'none' }).then(monitorUpdates).catch((error) => {
    console.warn('Offline shell registration failed:', error.message);
  });
}
