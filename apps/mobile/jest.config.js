/** @type {import('@jest/types').Config.ProjectConfig} */
module.exports = {
  preset: "jest-expo",
  modulePaths: ["<rootDir>/node_modules"],
  setupFiles: ["<rootDir>/test/setup.ts"],
}
