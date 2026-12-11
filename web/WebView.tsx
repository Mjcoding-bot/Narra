import { createElement, forwardRef, useEffect, useImperativeHandle, useRef } from 'react';

type Props = {
  source: { html: string };
  onMessage?: (event: { nativeEvent: { data: string } }) => void;
  onLoadEnd?: () => void;
  style?: { width?: number; height?: number; backgroundColor?: string };
};
const bridge = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; worker-src blob:; img-src data: blob:; connect-src blob:">
<script>
window.ReactNativeWebView = {postMessage: data => parent.postMessage({narraFrame:true,data}, '*')};
addEventListener('message', event => {
  if (event.source !== parent || typeof event.data?.narraCode !== 'string') return;
  const script = document.createElement('script');
  script.textContent = event.data.narraCode;
  document.head.append(script);
  script.remove();
});
</script>`;

export const WebView = forwardRef<{ injectJavaScript(code: string): void }, Props>(function WebView(props, ref) {
  const frame = useRef<HTMLIFrameElement>(null);
  const listener = useRef(props.onMessage);
  listener.current = props.onMessage;
  useImperativeHandle(ref, () => ({
    injectJavaScript: narraCode => frame.current?.contentWindow?.postMessage({ narraCode }, '*'),
  }), []);
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.source === frame.current?.contentWindow && event.data?.narraFrame && typeof event.data.data === 'string') {
        listener.current?.({ nativeEvent: { data: event.data.data } });
      }
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, []);
  return createElement('iframe', {
    ref: frame, title: props.style?.width === 1 ? 'PDF text extractor' : 'Select a passage',
    sandbox: 'allow-scripts', srcDoc: '<!doctype html>' + bridge + props.source.html.replace(/^<!doctype html>/i, ''),
    onLoad: props.onLoadEnd, style: { flex: 1, minHeight: 0, width: '100%', border: 0, ...props.style },
  });
});
