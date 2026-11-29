module.exports = function (api) {
  api.cache(true);
  return {
    presets: ["babel-preset-expo"],
    // `@/lib/*` aliases mirror the tsconfig paths so the bundler and the tests agree.
    plugins: [
      [
        "module-resolver",
        {
          alias: { "@": "./src" },
          extensions: [".ts", ".tsx", ".json", ".js"],
        },
      ],
    ],
  };
};
