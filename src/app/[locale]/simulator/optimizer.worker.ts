import type { OptimizerParams, SimResult } from "./useOptimizer";
import { runOptimizerSimulation, runStratifiedSimulation } from "./optimizerMath";

self.onmessage = (event: MessageEvent) => {
  const { type, payload, msgId } = event.data;

  if (type === "RUN_OPTIMIZER") {
    const params: OptimizerParams = payload;
    const { results, bestIndex } = runOptimizerSimulation(params, {
      onProgress: (progress) => {
        self.postMessage({ type: "PROGRESS", msgId, progress });
      },
    });
    self.postMessage({ type: "DONE", msgId, results, bestIndex });
  } else if (type === "GET_STRATIFIED") {
    const { r, params } = payload as { r: SimResult; params: OptimizerParams };
    const results = runStratifiedSimulation(r, params);
    self.postMessage({ type: "STRATIFIED_DONE", msgId, results });
  }
};
