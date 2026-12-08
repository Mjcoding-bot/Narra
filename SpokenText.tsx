import { Text } from 'react-native';

export default function SpokenText({ text, start, length }: { text: string; start: number; length: number }) {
  if (start < 0 || length < 1 || start >= text.length) return <>{text}</>;
  const end = Math.min(text.length, start + length);
  return <>{text.slice(0, start)}<Text style={{ backgroundColor: '#E2BF59', color: '#18130A' }}>
    {text.slice(start, end)}
  </Text>{text.slice(end)}</>;
}
