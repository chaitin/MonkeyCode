/** Server address entry uses the same native sheet host and content layout as device/status sheets. */
import React, { useContext, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { normalizeServerInput } from '../auth/login-flow';
import { SheetHeightContext } from '../ui/sheet-height';
import {
  SettingsButton,
  SettingsField,
  SettingsInput,
  SettingsScope,
} from '../ui/settings/controls';
import { useStyles } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';
import { SheetContent } from './SheetContent';

export function ServerSheet({
  serverUrl,
  onSubmit,
  onClose,
}: {
  serverUrl: string;
  onSubmit(serverUrl: string): void;
  onClose(): void;
}) {
  const styles = useStyles(makeStyles);
  const boundedHost = useContext(SheetHeightContext) !== null;
  const [draft, setDraft] = useState(serverUrl);
  const submitting = useRef(false);
  const normalized = normalizeServerInput(draft);
  const submit = () => {
    if (!normalized || submitting.current) return;
    submitting.current = true;
    onSubmit(normalized);
  };
  return (
    <SettingsScope style={[styles.scope, boundedHost && styles.boundedScope]}>
      <SheetContent
        title="添加服务器"
        description="登录后可以在这台服务器上的电脑之间切换任务。"
        testID="add-server-sheet"
        closeTestID="add-server-close"
        onClose={onClose}
      >
        <View style={styles.form}>
          <SettingsField label="服务器地址">
            <SettingsInput
              testID="login-server-input"
              value={draft}
              onChangeText={setDraft}
              placeholder="https://work.chaitin.net"
              keyboardType="url"
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="done"
              onSubmitEditing={submit}
            />
          </SettingsField>
          <SettingsButton
            testID="login-submit"
            disabled={!normalized}
            onPress={submit}
          >
            <SettingsButton.Label>继续登录</SettingsButton.Label>
          </SettingsButton>
        </View>
      </SheetContent>
    </SettingsScope>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    scope: { flex: 0, flexShrink: 1 },
    boundedScope: { flex: 1 },
    form: { gap: theme.space.md, paddingTop: theme.space.sm },
  });
