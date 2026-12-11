const { getDefaultConfig } = require('expo/metro-config');
const config = getDefaultConfig(__dirname);
const web = {
  'expo-file-system': 'files.ts',
  'expo-file-system/legacy': 'files.ts',
  'expo-document-picker': 'files.ts',
  'expo-sharing': 'files.ts',
  'expo-speech': 'speech.ts',
  'react-native-webview': 'WebView.tsx',
};
config.resolver.resolveRequest = (context, name, platform) =>
  context.resolveRequest(context, platform === 'web' && web[name] ? require.resolve('./web/' + web[name]) : name, platform);
module.exports = config;
