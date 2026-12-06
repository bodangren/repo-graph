import { appendFileSync } from "fs";

const marker = "/home/daniebo/Desktop/repo-graph/measure/runs/ci_cd_integration_20260528/probe-bunfig/marker2.txt";
appendFileSync(marker, "parent preload executed\n");
console.log("PARENT PRELOAD RAN");
