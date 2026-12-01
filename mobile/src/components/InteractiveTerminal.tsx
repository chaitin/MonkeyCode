import React, { useEffect, useRef, useState } from 'react';
import { Platform, ScrollView, Text, TextInput } from 'react-native';
import type { WebView as WebViewType } from 'react-native-webview';
import { createTerminalBuffer, pushTerminalOutput, bufferText } from '../terminal/ansi';
import { TerminalDisplay } from '../terminal/display';
import { terminalSource } from '../terminal/page';
import { useLocale, useT } from '../i18n/LocaleProvider';

type Props = {
  display: TerminalDisplay;
  controlling: boolean;
  onInput(data: string): void;
  onSize(cols: number, rows: number): void;
};

// 鸿蒙尚未集成原生 WebView，不让可选模块影响工作区其它页面。
function nativeWebView(): typeof WebViewType | null {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') return null;
  try { return require('react-native-webview').default; } catch { return null; }
}
const WebView = nativeWebView();

function PlainTerminal({ display, controlling, onInput }: Props) {
  const [buffer, setBuffer] = useState(createTerminalBuffer);
  const [input, setInput] = useState('');
  useEffect(() => display.attach(data => setBuffer(b => pushTerminalOutput(b, data, 2000))), [display]);
  return <><ScrollView style={{ flex: 1, backgroundColor: '#101215' }}><Text selectable style={{ color: '#e7e9eb' }}>{bufferText(buffer)}</Text></ScrollView>
    {controlling && <TextInput value={input} onChangeText={setInput} autoCapitalize="none" autoCorrect={false}
      onSubmitEditing={() => { onInput(input + '\r'); setInput(''); }} />}</>;
}

export function InteractiveTerminal(props: Props) {
  return WebView ? <TerminalWebView {...props} /> : <PlainTerminal {...props} />;
}

function TerminalWebView({ display, controlling, onInput, onSize }: Props) {
  const web = useRef<WebViewType<object>>(null);
  const [ready, setReady] = useState(false);
  const locale = useLocale();
  const t = useT();
  const label = t('workspace.terminalKeys');
  useEffect(() => {
    if (ready) web.current?.injectJavaScript('window.terminalBridge.localize(' + JSON.stringify(locale) + ',' + JSON.stringify(label) + ');true;');
  }, [ready, locale, label]);
  useEffect(() => {
    if (!ready) return;
    let pending = '', frame: number | null = null;
    const detach = display.attach(chunk => {
      pending += chunk;
      if (frame !== null || !pending) return;
      frame = requestAnimationFrame(() => {
        // 终端输出只作为字符串交给解析器，不拼成 HTML 或执行为脚本。
        web.current?.injectJavaScript('window.terminalBridge.write(' + JSON.stringify(pending) + ');true;');
        pending = ''; frame = null;
      });
    });
    return () => { detach(); if (frame !== null) cancelAnimationFrame(frame); };
  }, [display, ready]);
  useEffect(() => {
    if (ready) web.current?.injectJavaScript('window.terminalBridge.control(' + controlling + ');true;');
  }, [ready, controlling]);
  if (!WebView) return null;
  return <WebView<object> ref={web} testID="workspace-terminal-output" source={terminalSource}
    originWhitelist={['*']} onShouldStartLoadWithRequest={r => r.url === 'about:blank'}
    allowFileAccess={false} allowUniversalAccessFromFileURLs={false} domStorageEnabled={false}
    javaScriptCanOpenWindowsAutomatically={false} onOpenWindow={() => {}}
    keyboardDisplayRequiresUserAction={false}
    scrollEnabled={false} style={{ flex: 1, backgroundColor: '#101215' }}
    onLoadStart={() => setReady(false)}
    onMessage={({ nativeEvent }) => {
      let m;
      try { m = JSON.parse(nativeEvent.data); } catch { return; }
      if (!m || typeof m !== 'object') return;
      if (m.kind === 'ready') setReady(true);
      if (!controlling) return;
      if (m.kind === 'input' && typeof m.data === 'string' && m.data) onInput(m.data);
      if (m.kind === 'size' && Number.isInteger(m.cols) && Number.isInteger(m.rows)
        && m.cols >= 2 && m.cols <= 500 && m.rows >= 1 && m.rows <= 300) onSize(m.cols, m.rows);
    }} />;
}
