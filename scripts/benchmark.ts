import { evaluateDetectorBenchmark } from '../src/lib/synthetic/index.ts';

const report = evaluateDetectorBenchmark(40, 20270513);
console.log(report.notice);
console.log(
  `Samples: ${report.totalSamples} (${report.positiveSamples} positive, ${report.trickyNegativeSamples} tricky negative) in ${report.durationMs} ms\n`
);
console.table(
  report.metrics.map((m) => ({
    DataType: m.dataType,
    TP: m.truePositives,
    FP: m.falsePositives,
    FN: m.falseNegatives,
    Precision: m.precision.toFixed(4),
    Recall: m.recall.toFixed(4),
    F1: m.f1.toFixed(4),
  }))
);
