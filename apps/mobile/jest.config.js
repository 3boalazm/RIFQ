/**
 * jest-expo preset plus what a pnpm monorepo needs: transform React Native, Expo and the
 * workspace packages (they ship TypeScript/ESM under `node_modules/.pnpm/<pkg>@<ver>/...`), and
 * resolve the `@/` alias the bundler uses.
 *
 * jest-expo also turns the tsconfig `paths` into module mappings, so `@masaha/contracts` is read
 * from `packages/contracts/src` and transformed by Babel there. The helpers Babel then requires
 * (`@babel/runtime/helpers/...`) are not resolvable from that package under pnpm's strict layout,
 * so they are pinned to this app's own copy (a declared dependency).
 */
// The participant surface is a build switch (EXPO_PUBLIC_PARTICIPANT_SURFACE, D62); the tests
// exercise it, so this run is built with it on.
process.env.EXPO_PUBLIC_PARTICIPANT_SURFACE = "on";

module.exports = {
  preset: "jest-expo",
  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/src/$1",
    "^@babel/runtime/(.*)$": "<rootDir>/node_modules/@babel/runtime/$1",
  },
  transformIgnorePatterns: [
    "node_modules/(?!(\\.pnpm/[^/]+/node_modules/)?(@?react-native|react-native|expo|expo-.*|@expo|@expo-.*|@masaha)/)",
  ],
  testPathIgnorePatterns: ["/node_modules/"],
};
