import { defineFunction } from "@aws-amplify/backend";

export const rebalanceDisruptionFn = defineFunction({
  name: "shaadi-rebalance-disruption",
  entry: "./handler.ts",
  timeoutSeconds: 60,
});
