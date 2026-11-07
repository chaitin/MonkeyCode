/** Mirror App's sheet lifecycle: dismiss address entry before starting authorization. */
import React from 'react';
import { ServerSheet } from '../../src/components/ServerSheet';
import { closeSheet, useSheetRequest } from '../../src/store/sheets';
export function ServerSheetHost({ children }: { children: React.ReactNode }) {
  const request = useSheetRequest();
  return (
    <>
      {children}
      {request?.kind === 'server' ? (
        <ServerSheet
          serverUrl={request.serverUrl}
          onClose={closeSheet}
          onSubmit={address => {
            closeSheet();
            request.onSubmit(address);
          }}
        />
      ) : null}
    </>
  );
}
