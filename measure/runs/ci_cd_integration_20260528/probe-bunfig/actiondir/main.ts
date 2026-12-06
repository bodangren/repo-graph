// Simulates the action entrypoint at ${{ github.action_path }}/entry.ts.
// The real entrypoint holds INPUT_GITHUB-TOKEN in process.env.
console.log("main ran; token present: " + Boolean(process.env["INPUT_GITHUB-TOKEN"]));
