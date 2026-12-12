import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { createContext, useContext, type ComponentProps, type ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, Text, useWindowDimensions, View, type StyleProp, type TextProps, type TextStyle } from 'react-native';

export const dark = { bg: '#121214', card: '#1A1A1D', raised: '#222226', border: '#323236', text: '#F4F4F5', muted: '#B8B8BE', ink: '#121214', error: '#FFB4AB' };
export const light = { bg: '#FAFAFA', card: '#F4F4F5', raised: '#EFEFF1', border: '#D4D4D8', text: '#18181B', muted: '#52525B', ink: '#FFFFFF', error: '#BA1A1A' };
export const Theme = createContext(dark);
export type IconName = ComponentProps<typeof MaterialIcons>['name'];
export const desktopRailWidth = 256;

export function useDesktopLayout() {
  return useWindowDimensions().width >= 1024 && Platform.OS === 'web';
}

const fonts = { body: 'Commissioner', strong: 'CommissionerSemiBold', serif: 'CrimsonPro', serifStrong: 'CrimsonProSemiBold', mono: 'SourceCodePro' };

export function Txt({ children, kind = 'body', size = 15, tone = 'text', style, lines, ...props }: { children: ReactNode; kind?: keyof typeof fonts; size?: number; tone?: 'text' | 'muted' | 'ink' | 'error'; style?: StyleProp<TextStyle>; lines?: number } & Pick<TextProps, 'selectable' | 'accessibilityLiveRegion'>) {
  const c = useContext(Theme);
  return <Text {...props} numberOfLines={lines} style={[{ color: c[tone], fontSize: size, fontFamily: fonts[kind] }, style]}>{children}</Text>;
}

export function Icon({ name, size = 22, color }: { name: IconName; size?: number; color?: string }) {
  const c = useContext(Theme);
  return <MaterialIcons name={name} size={size} color={color ?? c.text} />;
}

export function IconButton({ name, label, onPress, disabled = false }: { name: IconName; label: string; onPress: () => void; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.center, { width: 44, height: 44, opacity: disabled ? 0.4 : pressed ? 0.65 : 1 }]}>
    <Icon name={name} size={23} />
  </Pressable>;
}

export function Button({ label, icon, onPress, secondary = false, disabled = false }: { label: string; icon?: IconName; onPress: () => void; secondary?: boolean; disabled?: boolean }) {
  const c = useContext(Theme);
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.button, { backgroundColor: secondary ? c.card : c.text, borderColor: secondary ? c.border : c.text, opacity: disabled ? 0.4 : pressed ? 0.7 : 1 }]}>
    {icon && <Icon name={icon} size={18} color={secondary ? c.text : c.ink} />}
    <Txt kind="strong" size={14} tone={secondary ? 'text' : 'ink'}>{label}</Txt>
  </Pressable>;
}

export function Card({ children }: { children: ReactNode }) {
  const c = useContext(Theme);
  return <View style={[styles.card, { backgroundColor: c.card, borderColor: c.border }]}>{children}</View>;
}

export function Section({ title, detail, compact = false }: { title: string; detail?: string; compact?: boolean }) {
  return <View style={[styles.row, styles.between]}>
    <Txt kind={compact ? 'serifStrong' : 'serif'} size={compact ? 21 : 25}>{title}</Txt>
    {detail && <Txt kind="mono" size={11} tone="muted">{detail}</Txt>}
  </View>;
}

export const styles = StyleSheet.create({
  center: { alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  between: { justifyContent: 'space-between' },
  copy: { flex: 1, gap: 4, minWidth: 0 },
  stack: { gap: 12 },
  centered: { alignItems: 'center', gap: 10 },
  centerText: { textAlign: 'center' },
  card: { borderWidth: 1, borderRadius: 12, padding: 16, gap: 14 },
  button: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 13, minHeight: 44, borderWidth: 1, borderRadius: 8, gap: 7 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 58, paddingHorizontal: 16, gap: 8 },
  content: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 24, gap: 24 },
  dock: { paddingHorizontal: 20, paddingVertical: 12, borderTopWidth: 1, gap: 8 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 18 },
  desktopColumns: { flexDirection: 'row', gap: 24 },
});
