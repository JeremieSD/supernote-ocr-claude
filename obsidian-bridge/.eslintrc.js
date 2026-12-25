module.exports = {
  root: true,
  extends: '@react-native',
  ignorePatterns: ['android/', 'build/', 'tools/preview/dist/'],
  rules: {
    // Screens are drawn for e-ink with many small one-off styles.
    'react-native/no-inline-styles': 'off',
  },
  overrides: [
    {
      // Hashing, base64 and UTF-8 are bit work by nature.
      files: ['src/core/bytes.ts', 'src/core/sha1.ts', 'src/core/remote/xml.ts', '__tests__/**'],
      rules: {'no-bitwise': 'off'},
    },
  ],
};
