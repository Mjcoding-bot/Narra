import { useContext, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import type { Passage } from './annotations';
import { Button, styles as s, Theme, Txt } from './ui';

type PageText = { index: number; text: string };

export default function PassageSelection({ first, count, readPage, onClose, onChoose }: {
  first: PageText; count: number; readPage: (index: number) => Promise<PageText>;
  onClose: () => void; onChoose: (passages: Passage[], addNote: boolean) => void;
}) {
  const c = useContext(Theme);
  const web = useRef<WebView<object>>(null);
  const [pages, setPages] = useState([first]);
  const [ready, setReady] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [passages, setPassages] = useState<Passage[]>([]);
  const [source] = useState(() => ({ html: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<style>body{margin:0;padding:20px;background:' + c.bg + ';color:' + c.text +
    ';font:21px/1.55 Georgia,serif;-webkit-user-select:text}section{white-space:pre-wrap;overflow-wrap:anywhere;padding-bottom:24px}section+section{border-top:1px solid ' + c.border +
    ';padding-top:24px}</style><main></main><script>' +
    'document.addEventListener("selectionchange",function(){var selection=getSelection(), result=[];' +
    'if(selection.rangeCount&&!selection.isCollapsed){var range=selection.getRangeAt(0);document.querySelectorAll("section").forEach(function(page){' +
    'var node=page.firstChild;if(!node||!range.intersectsNode(node))return;' +
    'var start=range.startContainer===node?range.startOffset:0,end=range.endContainer===node?range.endOffset:node.length;' +
    'if(end>start)result.push({page:Number(page.dataset.index),start:start,end:end});});}' +
    'window.ReactNativeWebView.postMessage(JSON.stringify(result));});</script>' }));

  useEffect(() => {
    if (!ready) return;
    web.current?.injectJavaScript('(' + JSON.stringify(pages) + ').forEach(function(page){' +
      'if(document.getElementById("page-"+page.index))return; var el=document.createElement("section");' +
      'el.id="page-"+page.index;el.dataset.index=page.index;el.textContent=page.text;document.querySelector("main").appendChild(el);});true;');
  }, [pages, ready]);

  async function appendPage() {
    setLoading(true);
    setError('');
    try {
      const next = await readPage(pages[pages.length - 1].index + 1);
      setPages(current => current.some(page => page.index === next.index) ? current : [...current, next]);
    } catch {
      setError('Could not load the next page.');
    } finally {
      setLoading(false);
    }
  }

  function receive(data: string) {
    try {
      const ranges = JSON.parse(data) as Pick<Passage, 'page' | 'start' | 'end'>[];
      setPassages(ranges.flatMap(({ page, start, end }) => {
        const text = pages.find(item => item.index === page)?.text;
        if (text === undefined || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > text.length || end <= start) return [];
        const quote = text.slice(start, end);
        return quote.trim() ? [{ page, start, end, quote, before: text.slice(Math.max(0, start - 32), start), after: text.slice(end, end + 32) }] : [];
      }));
    } catch {
      setPassages([]);
    }
  }

  return <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
      <View style={s.header}><Txt kind="serif" size={25}>Select passage</Txt><Button secondary label="Cancel" onPress={onClose} /></View>
      <Txt tone="muted" size={12} style={{ paddingHorizontal: 20, paddingBottom: 8 }}>Hold a word and drag the selection handles. Load another page to select across pages.</Txt>
      <WebView<object> ref={web} source={source} originWhitelist={['*']} onLoadEnd={() => setReady(true)}
        onShouldStartLoadWithRequest={request => request.url === 'about:blank'}
        onMessage={(event: WebViewMessageEvent) => receive(event.nativeEvent.data)} style={{ backgroundColor: c.bg }} />
      {!!error && <Txt tone="error" style={{ paddingHorizontal: 20 }}>{error}</Txt>}
      <View style={[s.row, { padding: 12, flexWrap: 'wrap' }]}>
        <Button label="Highlight" disabled={!passages.length} onPress={() => onChoose(passages, false)} />
        <Button secondary label="Add Note" disabled={!passages.length} onPress={() => onChoose(passages, true)} />
        {pages[pages.length - 1].index + 1 < count && <Button secondary label={loading ? 'Loading…' : 'Load next page'} disabled={loading} onPress={() => void appendPage()} />}
      </View>
  </SafeAreaView>;
}
