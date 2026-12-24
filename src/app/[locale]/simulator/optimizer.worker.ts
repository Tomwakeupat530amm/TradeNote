import type { OptimizerParams, SimResult } from "./useOptimizer";
import { runOptimizerSimulation, runStratifiedSimulation } from "./optimizerMath";
import { runMonteCarloSimulation, type MonteCarloInput } from "./monteCarloEngine";

self.onmessage = (event: MessageEvent) => {
  const { type, payload, msgId } = event.data;

  if (type === "RUN_MONTE_CARLO") {
    const input: MonteCarloInput = payload;
    const output = runMonteCarloSimulation(input);
    self.postMessage({ type: "MC_DONE", msgId, output });
  } else if (type === "RUN_OPTIMIZER") {
    const params: OptimizerParams = payload;
    const { results, bestIndex } = runOptimizerSimulation(params, {
      nSim: params.nSim,
      seed: params.seed,
      onProgress: (progress) => {
        self.postMessage({ type: "PROGRESS", msgId, progress });
      },
    });
    self.postMessage({ type: "DONE", msgId, results, bestIndex });
  } else if (type === "GET_STRATIFIED") {
    const { r, params } = payload as { r: SimResult; params: OptimizerParams };
    const results = runStratifiedSimulation(r, params, { seed: params.seed });
    self.postMessage({ type: "STRATIFIED_DONE", msgId, results });
  }
};
