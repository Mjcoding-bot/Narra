import { useContext, useRef, useState } from 'react';
import { Image, Modal, ScrollView, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { File } from 'expo-file-system';
import PdfWebView, { type PdfCommands, type PdfMessage } from './pdf-proof/PdfWebView';
import { Button, Theme, Txt, styles as s } from './ui';

export default function OriginalPdf({ file, onClose }: { file: File; onClose: () => void }) {
  const c = useContext(Theme);
  const engine = useRef<PdfCommands>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [image, setImage] = useState<Extract<PdfMessage, { type: 'rendered' }>>();
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [matches, setMatches] = useState<Extract<PdfMessage, { type: 'matches' }>['matches']>();
  const [error, setError] = useState('');
  function show(number: number) {
    setPage(number);
    setImage(undefined);
    engine.current?.send({ type: 'render', number });
  }
  function receive(message: PdfMessage) {
    if (message.type === 'document') { setTotal(message.pages); show(1); }
    if (message.type === 'rendered') setImage(message);
    if (message.type === 'matches') { setMatches(message.matches); setSearching(false); }
    if (message.type === 'error') { setError(message.message); setSearching(false); }
  }
  return <Modal visible onRequestClose={onClose}>
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
      <PdfWebView file={file} onMessage={receive} ref={engine} />
      <View style={s.header}><Txt kind="serif" size={24}>Original PDF</Txt><Button secondary label="Done" onPress={onClose} /></View>
      <View style={[s.row, { justifyContent: 'center', padding: 8 }]}>
        <Button secondary label="Previous" disabled={page <= 1 || !image || searching} onPress={() => show(page - 1)} />
        <Txt>{page} / {total || '…'}</Txt>
        <Button secondary label="Next" disabled={page >= total || !image || searching} onPress={() => show(page + 1)} />
      </View>
      <View style={[s.row, { padding: 10 }]}>
        <TextInput accessibilityLabel="Search in PDF" value={query} onChangeText={setQuery} placeholder="Search in PDF" placeholderTextColor={c.muted}
          style={{ flex: 1, padding: 10, color: c.text, backgroundColor: c.card }} />
        <Button secondary label={searching ? 'Searching…' : 'Search'} disabled={!image || !query.trim() || searching}
          onPress={() => { setSearching(true); setMatches(undefined); engine.current?.send({ type: 'search', query }); }} />
      </View>
      <ScrollView contentContainerStyle={{ padding: 12 }}>
        {error ? <Txt tone="error">{error}</Txt> : image ? <Image accessibilityLabel={`PDF page ${image.number}`} source={{ uri: image.uri }}
          style={{ width: '100%', maxWidth: 820, alignSelf: 'center', aspectRatio: image.width / image.height }} /> : <Txt>Loading page…</Txt>}
        {matches && <View style={[s.stack, { marginTop: 12 }]}>
          <Txt>{matches.length ? `${matches.length} matching pages` : 'No matches found.'}</Txt>
          {matches.map(match => <Button secondary key={match.page} label={`Page ${match.page} · ${match.excerpt}`}
            onPress={() => { setMatches(undefined); show(match.page); }} />)}
        </View>}
      </ScrollView>
    </SafeAreaView>
  </Modal>;
}
