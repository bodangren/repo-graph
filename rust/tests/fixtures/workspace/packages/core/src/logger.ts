export const logger = {
  warn(message: string): void {
    console.warn(message);
  },
  info: (message: string): void => {
    console.info(message);
  },
};
