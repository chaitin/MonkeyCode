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
import { t } from '../i18n';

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
        title={t('c2.addServer')}
        description="{t('c2.addServerHint')}"
        testID="add-server-sheet"
        closeTestID="add-server-close"
        onClose={onClose}
      >
        <View style={styles.form}>
          <SettingsField label={t('c2.serverAddress')}>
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
            <SettingsButton.Label>{t('c2.continueLogin')}</SettingsButton.Label>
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
