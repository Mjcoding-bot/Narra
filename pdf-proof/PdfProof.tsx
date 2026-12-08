import { getDocumentAsync } from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import { useContext, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, TextInput, View } from 'react-native';
import PdfWebView, { type PdfCommands, type PdfMessage } from './PdfWebView';
import { Button, IconButton, styles as s, Theme, Txt } from '../ui';

type ImportedPDF = { file: File; name: string };
type Phase = 'opening' | 'extracting' | 'checking' | 'ready' | 'error';
function removeCacheCopy(file: File) {
  try {
    if (file.uri.startsWith(Paths.cache.uri) && file.exists) file.delete();
  } catch {
    // Expo can reclaim the picker cache later if cleanup fails.
  }
}

export default function PdfProof({ onBack }: { onBack: () => void }) {
  const [pdf, setPDF] = useState<ImportedPDF>();
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(true);
  const pickerOpen = useRef(false);
  const fileRef = useRef<File | null>(null);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      if (fileRef.current) removeCacheCopy(fileRef.current);
    };
  }, []);

  async function pickPDF() {
    if (pickerOpen.current) return;
    pickerOpen.current = true;
    setPicking(true);
    setError('');
    try {
      const result = await getDocumentAsync({ type: 'application/pdf', copyToCacheDirectory: true });
      if (result.canceled) return;
      const asset = result.assets[0];
      const file = new File(asset.uri);
      if (!active.current) { removeCacheCopy(file); return; }
      if (!file.size) { removeCacheCopy(file); throw new Error('The selected PDF is empty or unavailable.'); }
      if (fileRef.current) removeCacheCopy(fileRef.current);
      fileRef.current = file;
      setPDF({ file, name: asset.name });
    } catch (err) {
      if (active.current) setError(err instanceof Error ? err.message : 'Could not import the PDF.');
    } finally {
      pickerOpen.current = false;
      if (active.current) setPicking(false);
    }
  }

  return <>
    <View style={s.header}>
      <IconButton name="arrow-back" label="Back to Settings" onPress={onBack} />
      <Txt kind="serif" size={24}>PDF.js Test</Txt>
      <View style={{ width: 44 }} />
    </View>
    <View style={{ paddingHorizontal: 20, gap: 8 }}>
      <Button label={picking ? 'Opening Files…' : 'Choose PDF'} icon="upload-file" disabled={picking} onPress={() => void pickPDF()} />
      {!!error && <Txt tone="error">{error}</Txt>}
    </View>
    {pdf ? <ProofDocument key={pdf.file.uri} pdf={pdf} /> :
      <View style={s.content}><Txt tone="muted">Choose a PDF to inspect its extracted text. Files opened here stay out of your library.</Txt></View>}
  </>;
}

function ProofDocument({ pdf }: { pdf: ImportedPDF }) {
  const c = useContext(Theme);
  const view = useRef<PdfCommands>(null);
  const phaseRef = useRef<Phase>('opening');
  const [phase, setPhase] = useState<Phase>('opening');
  const [pages, setPages] = useState(0);
  const [number, setNumber] = useState(1);
  const [jump, setJump] = useState('1');
  const [checkedPage, setCheckedPage] = useState(0);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [noText, setNoText] = useState(false);
  const [worker, setWorker] = useState(false);
  const timeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  function transition(next: Phase) {
    clearTimeout(timeout.current);
    phaseRef.current = next;
    setPhase(next);
    if (next !== 'ready' && next !== 'error') armTimeout();
  }

  function fail(message: string) {
    setError(message);
    transition('error');
  }

  function armTimeout() {
    clearTimeout(timeout.current);
    timeout.current = setTimeout(() => fail('The PDF extractor stopped responding. Choose the PDF again to retry.'), 30_000);
  }

  useEffect(() => {
    armTimeout();
    return () => clearTimeout(timeout.current);
  }, []);

  function send(message: object) { view.current?.send(message); }

  function requestPage(target: number) {
    transition('extracting');
    send({ type: 'page', number: target });
  }

  function onMessage(message: PdfMessage) {
    if (phaseRef.current === 'error') return;
    switch (message.type) {
        case 'document':
          setPages(message.pages);
          setWorker(message.worker);
          requestPage(1);
          break;
        case 'page':
          setNumber(message.number);
          setJump(String(message.number));
          setText(message.text);
          setNoText(false);
          transition('ready');
          break;
        case 'scan-progress':
          setCheckedPage(message.number);
          armTimeout();
          break;
        case 'no-text':
          setNoText(true);
          transition('ready');
          break;
        case 'error':
          fail(message.message);
          break;
    }
  }

  const busy = phase !== 'ready' && phase !== 'error';
  const target = Number(jump);
  return <>
    {phase !== 'error' && <PdfWebView file={pdf.file} ref={view} onMessage={onMessage} onRead={armTimeout} />}
    <View style={[s.content, { paddingBottom: 8, gap: 8 }]}>
      <Txt kind="strong" lines={2}>{pdf.name}</Txt>
      {pages > 0 && <Txt kind="mono" size={11} tone="muted">Page {number} of {pages} · {worker ? 'Web worker' : 'WebView fallback'}</Txt>}
      {phase !== 'error' && pages > 1 && <View style={[s.row, s.between]}>
        <IconButton name="chevron-left" label="Previous page" disabled={busy || number === 1} onPress={() => requestPage(number - 1)} />
        <TextInput accessibilityLabel="Page number" value={jump} onChangeText={setJump} keyboardType="number-pad"
          style={{ minWidth: 64, minHeight: 44, textAlign: 'center', color: c.text, backgroundColor: c.card, borderRadius: 8 }}
          selectTextOnFocus editable={!busy} />
        <Button secondary label="Go" disabled={busy || !Number.isInteger(target) || target < 1 || target > pages} onPress={() => requestPage(target)} />
        <IconButton name="chevron-right" label="Next page" disabled={busy || number >= pages} onPress={() => requestPage(number + 1)} />
      </View>}
    </View>
    <ScrollView key={number} contentContainerStyle={s.content} style={{ flex: 1 }} keyboardShouldPersistTaps="handled">
      {busy ? <View style={s.row}>
        <ActivityIndicator color={c.text} />
        <Txt tone="muted">{phase === 'opening' ? 'Opening PDF…' : phase === 'checking' ? `Checking page ${checkedPage} of ${pages}…` : 'Extracting page text…'}</Txt>
      </View> : phase === 'error' ? <Txt tone="error" accessibilityLiveRegion="polite">{error}</Txt> :
        text ? <Txt selectable style={{ lineHeight: 24 }}>{text}</Txt> :
        <View style={s.stack}>
          <Txt accessibilityLiveRegion="polite">{noText || pages === 1
            ? 'No selectable text found. Image-only PDFs require OCR.'
            : 'No selectable text on this page. If it’s a scan, it needs OCR.'}</Txt>
          {!noText && pages > 1 && <Button secondary label="Check document for text" onPress={() => {
            setCheckedPage(1);
            transition('checking');
            send({ type: 'scan' });
          }} />}
        </View>}
    </ScrollView>
  </>;
}
