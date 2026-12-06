// Prints the probe variables that a process holds.
console.log("DOTENV=" + (process.env.RG_PROBE_DOTENV ?? "unset"));
console.log("GIT_CONFIG_GLOBAL=" + (process.env.GIT_CONFIG_GLOBAL ?? "unset"));
