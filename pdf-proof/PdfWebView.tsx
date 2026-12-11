import { File, FileMode } from 'expo-file-system';
import { useImperativeHandle, useRef, type Ref } from 'react';
import { Platform, View } from 'react-native';
import { readCachedPage, saveCachedPage } from './pageCache';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';

const source = { html: require('./generated/html') as string };
const origins = ['*'];
const maxChunk = 32 * 1024;

export type PdfMessage =
  | { type: 'rendered'; number: number; uri: string; width: number; height: number }
  | { type: 'matches'; matches: { page: number; excerpt: string }[] }
  | { type: 'document'; pages: number; worker: boolean; title?: string; author?: string }
  | { type: 'page'; number: number; text: string; readingText?: string; heading?: string }
  | { type: 'contents'; entries: { title: string; page: number }[] }
  | { type: 'cover'; uri?: string }
  | { type: 'scan-progress'; number: number; total?: number }
  | { type: 'scan-complete'; pages: number }
  | { type: 'no-text' }
  | { type: 'error'; message: string };

export type PdfCommands = { send(message: object): void };

export default function PdfWebView({ file, onMessage, onRead, ref }: { file: File; onMessage: (message: PdfMessage) => void; onRead?: () => void; ref: Ref<PdfCommands> }) {
  const view = useRef<WebView<object>>(null);
  const opened = useRef(false);

  function send(message: object) {
    if (Platform.OS === 'web' && 'type' in message && message.type === 'page' && 'number' in message && typeof message.number === 'number') {
      const cached = readCachedPage(file, message.number);
      if (cached) { queueMicrotask(() => onMessage(cached)); return; }
    }
    view.current?.injectJavaScript(`window.narraPdfReceive(${JSON.stringify(message)}); true;`);
  }

  useImperativeHandle(ref, () => ({ send }));

  function fail(message: string) { onMessage({ type: 'error', message }); }

  async function receive(event: WebViewMessageEvent) {
    try {
      const message = JSON.parse(event.nativeEvent.data) as PdfMessage
        | { type: 'ready' }
        | { type: 'range'; id: number; start: number; length: number };
      if (message.type === 'ready') {
        if (opened.current) return;
        opened.current = true;
        send({ type: 'open', length: file.size });
      } else if (message.type === 'range') {
        onRead?.();
        const { id, start, length } = message;
        if (!Number.isSafeInteger(id) || !Number.isSafeInteger(start) || !Number.isSafeInteger(length) ||
          start < 0 || length < 1 || length > maxChunk || start + length > file.size) {
          throw new Error('The PDF extractor requested an invalid file range.');
        }
        const handle = file.open(FileMode.ReadOnly);
        try {
          handle.offset = start;
          const bytes = await handle.readBytes(length);
          let binary = '';
          for (let i = 0; i < bytes.length; i += 4096) {
            binary += String.fromCharCode(...bytes.subarray(i, i + 4096));
          }
          send({ type: 'range-data', id, data: btoa(binary) });
        } finally {
          handle.close();
        }
      } else {
        if (Platform.OS === 'web' && message.type === 'page') saveCachedPage(file, message);
        onMessage(message);
      }
    } catch (error) {
      fail(error instanceof Error ? error.message : 'Could not read this PDF.');
    }
  }

  return <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants"
    style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }}>
    <WebView<object> ref={view} source={source} originWhitelist={origins}
      style={{ width: 1, height: 1 }} scrollEnabled={false}
      onShouldStartLoadWithRequest={request => request.url === 'about:blank'}
      onMessage={receive} onError={() => fail('Could not load the local PDF extractor.')}
      onContentProcessDidTerminate={() => fail('iOS stopped the PDF extractor. Reopen the book to try again.')} />
  </View>;
}
