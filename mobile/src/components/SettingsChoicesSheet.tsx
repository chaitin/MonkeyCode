/** Settings selectors reuse the native sheet host and HeroUI list items. */
import React, { useContext } from 'react';
import { StyleSheet } from 'react-native';
import { SettingsScope, SettingsListGroup } from '../ui/settings/controls';
import { SettingsRow } from '../ui/settings/SettingsRow';
import { SheetContent } from './SheetContent';
import type { SheetRequest } from '../store/sheets';
import { SheetHeightContext } from '../ui/sheet-height';
import { t } from '../i18n';
export function SettingsChoicesSheet({
  request,
  onClose,
}: {
  request: Extract<SheetRequest, { kind: 'settings-choices' }>;
  onClose(): void;
}) {
  const bounded = useContext(SheetHeightContext) !== null;
  return (
    <SettingsScope style={[styles.scope, bounded && styles.bounded]}>
      <SheetContent
        title={request.title}
        description={t('c7.chooseModelHint')}
        testID="settings-choices-sheet"
        closeTestID="settings-choices-close"
        onClose={onClose}
      >
        <SettingsListGroup>
          {request.options.map(x => (
            <SettingsRow
              key={x.id}
              label={x.label}
              subtitle={x.subtitle}
              onPress={() => {
                request.onSelect(x.id);
                onClose();
              }}
            />
          ))}
        </SettingsListGroup>
      </SheetContent>
    </SettingsScope>
  );
}
const styles = StyleSheet.create({
  scope: { flex: 0, flexShrink: 1 },
  bounded: { flex: 1 },
});
