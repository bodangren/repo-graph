import { readFileSync, writeFileSync } from "fs";

const dir = process.argv[2]!;
const good = JSON.parse(readFileSync(`${dir}/cwd/benchmark/baseline.json`, "utf8"));
writeFileSync(`${dir}/baseline-good.json`, JSON.stringify(good, null, 2));
const scale = (factor: number) => {
  const copy = JSON.parse(JSON.stringify(good));
  for (const section of Object.keys(copy.metrics)) {
    for (const key of Object.keys(copy.metrics[section])) {
      if (key !== "samples") copy.metrics[section][key] *= factor;
    }
  }
  return copy;
};
writeFileSync(`${dir}/baseline-big.json`, JSON.stringify(scale(100), null, 2));
writeFileSync(`${dir}/baseline-small.json`, JSON.stringify(scale(0.01), null, 2));
const negative = JSON.parse(JSON.stringify(good));
negative.metrics.deps.p50 = -1;
writeFileSync(`${dir}/baseline-negative.json`, JSON.stringify(negative, null, 2));
const nullValue = JSON.parse(JSON.stringify(good));
nullValue.metrics.path.p95 = null;
writeFileSync(`${dir}/baseline-nullvalue.json`, JSON.stringify(nullValue, null, 2));
const negativeAlt = JSON.parse(JSON.stringify(good));
negativeAlt.metrics.stats.durationMs = -0.5;
writeFileSync(`${dir}/baseline-negative2.json`, JSON.stringify(negativeAlt, null, 2));
writeFileSync(`${dir}/baseline-nullfile.json`, "null");
writeFileSync(`${dir}/baseline-corrupt.json`, '{ "metrics": {');
writeFileSync(`${dir}/baseline-empty.json`, "{}");
const zero = JSON.parse(JSON.stringify(good));
zero.metrics.stats.durationMs = 0;
writeFileSync(`${dir}/baseline-zero.json`, JSON.stringify(zero, null, 2));
const str = JSON.parse(JSON.stringify(good));
str.metrics.scan.durationMs = "fast";
writeFileSync(`${dir}/baseline-string.json`, JSON.stringify(str, null, 2));
console.log("ok");
