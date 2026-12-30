export function readSettings() {
  return {
    database: process.env.DATABASE_URL,
    secret: process.env.MISSING_SECRET,
  };
}
