const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
// Quiet Clarity exposes its generated JSON via a package export.
config.resolver.unstable_enablePackageExports = true;
module.exports = config;
