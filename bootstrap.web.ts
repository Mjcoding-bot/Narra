import '@expo/metro-runtime';
import { registerRootComponent } from 'expo';
import { Alert } from 'react-native';
import App from './App';
import { initializeStorage } from './web/files';

Alert.alert = (title, message, buttons) => {
  const dialog = document.createElement('dialog');
  dialog.style.cssText = 'padding:20px;max-width:min(360px,85vw);border:1px solid #414148;border-radius:14px;color:#f4f4f5;background:#1a1a1d;font:15px system-ui';
  const heading = document.createElement('h2');
  heading.textContent = title ?? 'Narra';
  dialog.append(heading);
  if (message) {
    const paragraph = document.createElement('p');
    paragraph.textContent = message;
    dialog.append(paragraph);
  }
  for (const option of buttons?.length ? buttons : [{ text: 'OK' }]) {
    const button = document.createElement('button');
    button.textContent = option.text ?? 'OK';
    button.style.cssText = 'display:block;width:100%;min-height:44px;margin-top:8px;border-radius:8px;border:1px solid #414148;background:#222226;color:inherit';
    button.onclick = () => { dialog.close(); option.onPress?.(); };
    dialog.append(button);
  }
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
};

initializeStorage().then(() => {
  registerRootComponent(App);
  document.getElementById('narra-loading')?.remove();
  if (!__DEV__ && 'serviceWorker' in navigator) {
    void navigator.serviceWorker.register('/sw.js').catch(console.error);
  }
}).catch(() => {
  const message = document.createElement('p');
  message.textContent = 'Narra could not open browser storage. Enable site storage and reload.';
  document.getElementById('narra-loading')?.replaceWith(message);
});
