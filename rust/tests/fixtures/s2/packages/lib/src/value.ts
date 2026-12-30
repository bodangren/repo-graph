function makeJoin(): (a: string, b: string) => string {
  return (a: string, b: string) => a + b;
}

export const join = makeJoin();
