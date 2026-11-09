/** Keep real HeroUI components; only replace native animation and CSS compilation in Jest. */
jest.mock('react-native-worklets', () =>
  require('react-native-worklets/src/mock'),
);
jest.mock('react-native-reanimated', () => ({
  ...require('react-native-reanimated/mock'),
  useReducedMotion: () => false,
}));
jest.mock('uniwind', () => ({
  Uniwind: { updateInsets: jest.fn(), currentTheme: 'dark' },
  ScopedTheme: ({ children }) => children,
  ScopedVariables: ({ children }) => children,
  useUniwind: () => ({ theme: 'dark', hasAdaptiveThemes: false }),
  useCSSVariable: variables =>
    Array.isArray(variables) ? variables.map(() => '#888888') : '#888888',
  useResolveClassNames: () => ({}),
  withUniwind: component => component,
}));
