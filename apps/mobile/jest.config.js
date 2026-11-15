/** @type {import('@jest/types').Config.ProjectConfig} */
module.exports = {
  preset: "jest-expo",
  modulePaths: ["<rootDir>/node_modules"],
  setupFiles: ["react-native-gesture-handler/jestSetup", "<rootDir>/test/setup.ts"],
}
