import { defineFunction } from "@aws-amplify/backend";

export const seedDemoFn = defineFunction({
  name: "shaadi-seed-demo",
  entry: "./handler.ts",
  timeoutSeconds: 60,
});
