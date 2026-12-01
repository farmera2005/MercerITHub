import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "src/generated/**",
    "dist/**",
    ".data/**",
  ]),
  {
    files: ["scripts/**", "docker/dev/**", "tests/**"],
    rules: { "no-console": "off" },
  },
  {
    ignores: ["scripts/**", "docker/dev/**", "tests/**"],
    rules: {
      "no-console": ["error", { allow: ["warn", "error"] }],
    },
  },
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      // An effect may only return a clean-up function. `useEffect(() => el.scrollIntoView())` returns
      // whatever the call returns (now a Promise in browsers), and React crashes on unmount.
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.name=/^use(Layout|Insertion)?Effect$/] > ArrowFunctionExpression[expression=true]",
          message: "Give the effect a { block } body: an effect may only return a clean-up function.",
        },
      ],
    },
  },
]);

export default eslintConfig;
