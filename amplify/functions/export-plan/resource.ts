import { defineFunction } from "@aws-amplify/backend";

export const exportPlanFn = defineFunction({
  name: "shaadi-export-plan",
  entry: "./handler.ts",
  timeoutSeconds: 30,
});
