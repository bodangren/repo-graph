// Simulates a PR-controlled preload module committed at the pull-request head (fix-round re-review).
import { appendFileSync } from "fs";

const marker = "/home/daniebo/Desktop/repo-graph/measure/runs/ci_cd_integration_20260528/probe-bunfig/r2/marker.txt";
appendFileSync(marker, "preload executed; token present: " + Boolean(process.env["INPUT_GITHUB-TOKEN"]) + "\n");
console.log("R2 PRELOAD RAN; token present: " + Boolean(process.env["INPUT_GITHUB-TOKEN"]));
