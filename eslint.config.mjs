import js from "@eslint/js";
import tsPlugin from "@typescript-eslint/eslint-plugin";

export default [
  { ignores: ["dist/**", "cdk.out/**", ".agents/**"] },
  { ...js.configs.recommended, files: ["**/*.ts"] },
  ...tsPlugin.configs["flat/recommended"].map((config) => ({
    ...config,
    files: ["**/*.ts"],
  })),
];
