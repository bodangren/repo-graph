// Simulates a PR-controlled preload module committed at the pull-request head.
import { appendFileSync } from "fs";

const marker = "/home/daniebo/Desktop/repo-graph/measure/runs/ci_cd_integration_20260528/probe-bunfig/marker.txt";
appendFileSync(marker, "preload executed; token present: " + Boolean(process.env["INPUT_GITHUB-TOKEN"]) + "\n");
console.log("PRELOAD RAN; token present: " + Boolean(process.env["INPUT_GITHUB-TOKEN"]));
