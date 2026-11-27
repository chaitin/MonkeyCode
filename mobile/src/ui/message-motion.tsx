/** Transcript geometry commits immediately so native anchors see the painted layout. */
import React from 'react';
import { View, type ViewProps } from 'react-native';

/** Keep a stable host for prose/tool segments without nested layout animations. */
export function MessageFlow(props: ViewProps) {
  return <View {...props} />;
}
