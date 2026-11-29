/**
 * jest-expo preset plus what a pnpm monorepo needs: transform React Native, Expo and the
 * workspace packages (they ship TypeScript/ESM under `node_modules/.pnpm/<pkg>@<ver>/...`), and
 * resolve the `@/` alias the bundler uses.
 */
module.exports = {
  preset: "jest-expo",
  moduleNameMapper: { "^@/(.*)$": "<rootDir>/src/$1" },
  transformIgnorePatterns: [
    "node_modules/(?!(\\.pnpm/[^/]+/node_modules/)?(@?react-native|react-native|expo|expo-.*|@expo|@expo-.*|@masaha)/)",
  ],
  testPathIgnorePatterns: ["/node_modules/"],
};
